"""Reading a book's Amazon (the Amazon orders spike, 2026-11-06).

Logs in as the connection's owner (their password, and codes made from their authenticator
app's setup key), or reuses the session kept from last time, then reads Amazon's Transactions
page for the charges since the connection's `sync_from` and each order behind them that hasn't
been read yet. Everything is through `amazon-orders`, which parses Amazon's own pages: Amazon
has no API for a shopper's orders. Nothing here writes to the books.
"""

import datetime
import hashlib
import json
import logging
import os
import re
import subprocess
import sys
import time
from decimal import Decimal
from typing import Any, Callable
from urllib.parse import urlencode, urljoin, urlparse

import pyotp
from amazonorders.conf import AmazonOrdersConfig, cookies_file_lock
from amazonorders.exception import AmazonOrdersAuthError, AmazonOrdersError
from amazonorders.orders import AmazonOrders
from amazonorders.session import AmazonSession, IODefault
from amazonorders.transactions import AmazonTransactions
from playwright.sync_api import Error as PlaywrightError, sync_playwright

from . import seal
from .db import Db

log = logging.getLogger("shops.amazon")

# Orders read again on every sync (their shipments and charges may still change).
RECENT_DAYS = 14
# Between one order's page and the next: a person's pace, not a crawler's.
ORDER_PAUSE_SECONDS = 1.0
# After the first sweep reads back to `sync_from`, each sync reads back two weeks before the last
# (Kael, 2026-12-21: "the daily sweep should only go back two weeks"; and before: "it's not the
# end of the world if we miss one or two Amazon orders"), so each morning's is a few pages, not
# every charge since the start. From the last sync, not today, so days it didn't run aren't lost.
BACK_READ_DAYS = 14
# How far a charge's date may move between syncs and still be the same charge. Seen on Emmer
# (2026-11-21): a charge read the day Amazon makes it is dated a day later from the next sync on.
REDATED_DAYS = 3
# Amazon's FSA or HSA mark (HSA tracking, read from real orders on Emmer 2026-11-19): every item
# on an order's page has this block, holding "FSA or HSA eligible" when it is and empty when it
# isn't; the order's summary has a line for the eligible amount, tax and shipping included.
HEALTH_BENEFIT = '[data-component="healthBenefitAccountInformation"]'
ELIGIBLE = re.compile(r"\beligible\b", re.I)
FSA_HSA = re.compile(r"\b(FSA|HSA)\b")
# An order number, as Amazon writes them ("111-1234567-1234567", "D01-…"): a file's name.
ORDER_NUMBER = re.compile(r"[A-Za-z0-9-]{1,40}")
# How long printing an invoice may take, its pictures and styles loading.
INVOICE_TIMEOUT_MS = 30_000
# Where an invoice's pictures and styles come from: Amazon's image hosts, not its pages.
IMAGE_HOSTS = ("media-amazon.com", "ssl-images-amazon.com")


class NeedsPerson(Exception):
    """Amazon asked for something only a person can give: a captcha, a choice of device, a code
    the setup key can't make."""


class NoPrompts(IODefault):
    """A server has nobody to ask: Amazon's questions stop the sync and say what was asked."""

    def echo(self, msg: str, **kwargs: Any) -> None:
        log.info("amazon says: %s", msg)

    def prompt(self, msg: str, type: Any = None, **kwargs: Any) -> Any:
        choices = kwargs.get("choices")
        raise NeedsPerson(f"Amazon asked: {msg}" + (f" ({', '.join(map(str, choices))})" if choices else ""))


class BotCheck(AmazonOrdersError):
    """Amazon showed its "not a robot" check on a page read after logging in."""


def challenged(constants: Any, parsed: Any) -> bool:
    """Whether a page is Amazon's JavaScript bot check (its "not a robot" text, or Akamai's
    interstitial)."""
    if parsed is None:
        return False
    return bool(
        re.search(constants.JS_ROBOT_TEXT_REGEX, parsed.text)
        or re.search(constants.AKAMAI_INTERSTITIAL_REGEX, str(parsed))
    )


class Session(AmazonSession):
    """amazon-orders' session, with two changes from what Emmer met (2026-11-07):

    - **It signs in in a browser** (`browser_sign_in`), not with amazon-orders' requests and
      forms: from Emmer, Amazon answered those with its bot check, and amazon-orders' browser
      never cleared it. Its cookies become the session's, kept as amazon-orders keeps its own.
    - **A challenge after logging in is an error that says so,** rather than a page read as
      having no charges.
    """

    def __init__(self, *args: Any, step: Callable[[str], None] = lambda s: None, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.step = step

    def login(self) -> None:
        if self._sign_in_required:
            self.logout()
        if not self.auth_cookies_stored():
            browser_sign_in(self, self.step)
        self.is_authenticated = True

    def request(self, method: str, url: str, persist_cookies: bool | None = None, binary: bool = False, **kwargs: Any) -> Any:
        response = super().request(method, url, persist_cookies=persist_cookies, binary=binary, **kwargs)
        if not binary and self._pass_checkpoint(response):
            response = super().request(method, url, persist_cookies=persist_cookies, binary=binary, **kwargs)
            if self._checkpoint(response):
                raise NeedsPerson("Amazon keeps asking to tick \"I am human\" before showing your account.")
        if self.is_authenticated and not binary and challenged(self.config.constants, response.parsed):
            raise BotCheck(
                f"Amazon asked for its \"not a robot\" check reading {urlparse(url).path}. Try again later."
            )
        return response

    @staticmethod
    def _checkpoint(response: Any) -> Any:
        """Amazon's "Check the box to continue: I am human" page, put in front of a signed-in
        session's pages (met on Emmer right after signing in, 2026-11-07), if it's this one."""
        return response.parsed.select_one(CHECKPOINT_FORM) if response.parsed else None

    def _pass_checkpoint(self, response: Any) -> bool:
        """Tick the checkpoint's box and continue, as its form does. Whether there was one."""
        form = self._checkpoint(response)
        if form is None:
            return False
        data = {i["name"]: i.get("value", "") for i in form.select("input[type='hidden'][name]")}
        data[CHECKPOINT_BOX] = "true"
        log.info("Amazon asked to tick \"I am human\"; ticking it")
        super().request("POST", urljoin(response.response.url, form.get("action") or ""), data=data)
        return True


CHECKPOINT_FORM = "form#checkpointForm"
CHECKPOINT_BOX = "continueCheck"


# Signing in in a browser (2026-11-07). Probed from Emmer without an account: Playwright's
# headless shell (what amazon-orders launches, its user agent saying "HeadlessChrome") never got
# past Amazon's bot check, while a full Chromium in its new headless mode, with an ordinary user
# agent and without the automation flag, got Amazon's own sign-in page at once. So the whole
# sign-in happens there, answering each page as a person would.

SIGN_IN_SECONDS = 180  # the whole sign-in
STUCK_SECONDS = 30  # one page, unchanged, before it's one nothing here can answer
BROWSER_ARGS = ["--disable-blink-features=AutomationControlled"]


def ensure_browser(pw: Any, step: Callable[[str], None], install: Callable[[], None] | None = None) -> None:
    """Make sure Playwright's Chromium is there, downloading it the first time it's needed. The
    server's image has it already; the desktop app downloads it on demand, into
    PLAYWRIGHT_BROWSERS_PATH, rather than shipping it with every install (Desktop, decision 1)."""
    if os.path.exists(pw.chromium.executable_path):
        return
    step("Downloading the browser Amazon's sign-in needs (once: a few hundred MB)…")
    log.info("no Chromium at %s: downloading it", pw.chromium.executable_path)
    (install or _install_chromium)()


def _install_chromium() -> None:
    done = subprocess.run(
        [sys.executable, "-m", "playwright", "install", "chromium"], capture_output=True, text=True
    )
    if done.returncode != 0:
        last = (done.stderr or done.stdout).strip().splitlines()[-1:] or ["no output"]
        raise AmazonOrdersError(f"Couldn't download the browser Amazon's sign-in needs: {last[0]}")


def browser_sign_in(session: Session, step: Callable[[str], None]) -> None:
    """Sign in to Amazon in a browser (the email, the password, a code made from the
    authenticator app's setup key) and make its cookies the session's. Raises NeedsPerson when
    Amazon asks what only a person can answer, AmazonOrdersAuthError when it refuses what it was
    given, and AmazonOrdersError otherwise. A page it stopped on is kept, as a screenshot and its
    HTML, in the connection's `output` directory."""
    constants = session.config.constants
    with sync_playwright() as pw:
        ensure_browser(pw, step)
        browser = pw.chromium.launch(headless=True, channel="chromium", args=BROWSER_ARGS)
        page = None
        try:
            context = browser.new_context(
                user_agent=constants.BASE_HEADERS["User-Agent"],
                locale="en-US",
                viewport={"width": 1366, "height": 900},
            )
            page = context.new_page()
            page.on("console", lambda m: m.type == "error" and log.info("Amazon's page says: %s", m.text[:300]))
            page.on("pageerror", lambda e: log.info("Amazon's page failed: %s", str(e)[:300]))
            page.goto(
                f"{constants.SIGN_IN_URL}?{urlencode(constants.SIGN_IN_QUERY_PARAMS)}", wait_until="domcontentloaded"
            )
            _answer_until_signed_in(session, context, page, step)
            page.wait_for_timeout(2000)  # the last redirects' cookies
            _take_cookies(session, context)
        except PlaywrightError as e:
            _keep_page(session, page, "signin-failed")
            raise AmazonOrdersError(f"The browser stopped signing in to Amazon: {str(e).splitlines()[0]}") from e
        except (NeedsPerson, AmazonOrdersError):
            _keep_page(session, page, "signin-failed")
            raise
        finally:
            browser.close()
    log.info("signed in to Amazon in a browser")


def _answer_until_signed_in(session: Session, context: Any, page: Any, step: Callable[[str], None]) -> None:
    deadline = time.monotonic() + SIGN_IN_SECONDS
    answered: dict[str, int] = {}
    showing, since = None, time.monotonic()
    while time.monotonic() < deadline:
        try:
            if _signed_in(session, context, page):
                return
            now = _answer(session, page, answered, step)
        except PlaywrightError as e:  # the page navigated while being read
            log.debug("sign-in page changed while read: %s", e)
            now = "navigating"
        if now != showing:
            log.info("Amazon's sign-in: %s", now)
            showing, since = now, time.monotonic()
        elif time.monotonic() - since > STUCK_SECONDS and now != "approval":
            raise NeedsPerson(f"Amazon's sign-in stopped at a page it can't answer ({now}): {_heading(page)}")
        page.wait_for_timeout(1500)
    raise NeedsPerson(f"Signing in to Amazon took over {SIGN_IN_SECONDS} seconds, at: {_heading(page)}")


def _answer(session: Session, page: Any, answered: dict[str, int], step: Callable[[str], None]) -> str:
    """Answer the page Amazon's sign-in is showing, if it's one that can be; say which it is."""
    selectors = session.config.selectors

    def visible(selector: str | list[str]) -> Any | None:
        for s in [selector] if isinstance(selector, str) else selector:
            found = page.locator(s).first
            if found.count() and found.is_visible():
                return found
        return None

    def gone(field: Any, seconds: int) -> bool:
        try:
            field.wait_for(state="hidden", timeout=seconds * 1000)
            return True
        except PlaywrightError:
            return False

    def submit(field: Any) -> None:
        """Send the page's answer as a person would, with its form's button (else Enter), and
        give Amazon time to answer. When Amazon's own script holds the form back (on Emmer, the
        password page's never sent it, 2026-11-07), it's sent as a plain form, as amazon-orders
        sends it: only if nothing was sent, so an answer never goes twice."""
        host = urlparse(page.url).hostname
        sent: list[str] = []

        def sending(request: Any) -> None:
            url = urlparse(request.url)
            if request.method == "POST" and url.hostname == host and url.path.startswith(("/ap/", "/ax/")):
                sent.append(url.path)

        page.on("request", sending)
        try:
            button = field.locator("xpath=ancestor::form[1]//*[@type='submit']").first
            if button.count() and button.is_visible():
                button.click()
            else:
                field.press("Enter")
            if not gone(field, 20) and not sent:
                log.info("Amazon's page didn't send its form; sending it as a plain form")
                field.evaluate("f => HTMLFormElement.prototype.submit.call(f.form)")
            gone(field, 45)
        finally:
            page.remove_listener("request", sending)
        alert = _alert(page)
        log.info(
            "Amazon's sign-in, after answering: %s (sent %s)%s",
            urlparse(page.url).path, ", ".join(sent) or "nothing", f", saying {alert!r}" if alert else "",
        )

    def first_time(what: str) -> bool:
        """Whether this page hasn't been answered yet. An email or password is never sent twice:
        a page asking again with an error ends the sign-in with it; one without, it waits on."""
        answered[what] = answered.get(what, 0) + 1
        if answered[what] == 1:
            return True
        if alert := _alert(page):
            raise AmazonOrdersAuthError(f"Amazon didn't take the {what}: {alert}")
        return False

    if code := visible("input[name='otpCode']"):
        if not session.otp_secret_key:
            raise NeedsPerson("Amazon asked for a two-step code: add the authenticator app's setup key.")
        if not first_time("two-step code"):
            # Refused with an error (first_time raised otherwise): one more, with the next code.
            if answered["two-step code"] > 2:
                raise AmazonOrdersAuthError(f"Amazon didn't take the two-step codes: {_alert(page) or _heading(page)}")
            time.sleep(31 - time.time() % 30)
        step("Logging in to Amazon: its two-step code…")
        code.fill(pyotp.TOTP(session.otp_secret_key.replace(" ", "")).now())
        if remember := visible("input[name='rememberDevice']"):
            remember.check()
        submit(code)
        return "two-step code"
    if visible("input[name='customerName']") or visible("#ap_register_form"):
        # Never fill in Amazon's sign-up form: that's an email it doesn't know.
        raise AmazonOrdersAuthError(f"Amazon doesn't know the email {session.username}: {_heading(page)}")
    if visible(selectors.INTENT_FORM_SELECTOR):
        # What Amazon says after an email it can't sign in with (amazon-orders stops here too).
        message = visible(selectors.INTENT_MESSAGE_SELECTOR)
        text = " ".join(message.inner_text().split())[:200] if message else _heading(page)
        raise AmazonOrdersAuthError(f"Amazon wouldn't sign in {session.username}: {text}")
    if (
        visible(selectors.CAPTCHA_1_FORM_SELECTOR)
        or visible(selectors.CAPTCHA_2_FORM_SELECTOR)
        or visible(selectors.ACIC_VISUAL_CAPTCHA_MODAL_SELECTOR)
        or visible("input[name='guess']")  # a picture beside the password, asked again
    ):
        raise NeedsPerson(f"Amazon asked for a picture puzzle (a captcha): {_heading(page)}")
    if password := visible("input[name='password']"):
        if not first_time("password"):
            return "password (waiting for Amazon)"
        step("Logging in to Amazon: the password…")
        if (email := visible(selectors.SIGN_IN_EMAIL_INPUT_SELECTOR)) and not email.input_value():
            email.fill(session.username or "")  # the older page asks for both at once
        password.fill(session.password or "")
        if remember := visible("input[name='rememberMe']"):
            remember.check()
        submit(password)
        return "password"
    if email := visible(selectors.SIGN_IN_EMAIL_INPUT_SELECTOR):
        if not first_time("email"):
            return "email (waiting for Amazon)"
        step("Logging in to Amazon: the email…")
        email.fill(session.username or "")
        submit(email)
        return "email"
    if visible(selectors.MFA_DEVICE_SELECT_FORM_SELECTOR):
        # Where to send a code: the authenticator app, if it's offered.
        if not first_time("choice of where to send a code"):
            return "choice of where to send a code (waiting for Amazon)"
        app = page.locator(f"{selectors.MFA_DEVICE_SELECT_INPUT_SELECTOR}[value*='TOTP']").first
        if not app.count():
            raise NeedsPerson(f"Amazon asked where to send a code, and the authenticator app isn't offered: {_heading(page)}")
        app.check(force=True)
        page.locator(f"{selectors.MFA_DEVICE_SELECT_FORM_SELECTOR} input[type='submit']").first.click()
        return "choice of where to send a code"
    if link := visible(selectors.PASSKEY_PASSWORD_CHALLENGE_LINK_SELECTOR):
        if not first_time("passkey"):
            return "passkey (waiting for Amazon)"
        link.click()
        return "passkey (using the password instead)"
    if visible(CHECKPOINT_FORM):
        if not first_time("\"I am human\" box"):
            return "\"I am human\" box (waiting for Amazon)"
        step("Logging in to Amazon: its \"I am human\" box…")
        page.locator(f"{CHECKPOINT_FORM} input[name='{CHECKPOINT_BOX}']").first.check(force=True)
        page.locator(f"{CHECKPOINT_FORM} [type='submit']").first.click()
        page.wait_for_load_state("domcontentloaded")
        return "\"I am human\" box"
    if button := visible("button:has-text('Continue shopping'), input[type='submit'][value*='Continue shopping']"):
        if answered.setdefault("continue shopping", 0) >= 3:
            return "continue shopping (waiting for Amazon)"
        answered["continue shopping"] += 1
        button.click()
        return "continue shopping"
    if visible(selectors.CAPTCHA_OTP_FORM_SELECTOR) or visible("input[name='code']"):
        raise NeedsPerson(f"Amazon sent a code to check it's you, which only you can read: {_heading(page)}")
    text = page.evaluate("document.body ? document.body.innerText : ''")
    if re.search(session.config.constants.JS_ROBOT_TEXT_REGEX, text) or re.search(
        session.config.constants.AKAMAI_INTERSTITIAL_REGEX, page.content()
    ):
        step("Logging in to Amazon: its \"not a robot\" check…")
        return "bot check"
    if re.search(r"approv", text, re.I):
        step("Logging in to Amazon: approve the sign-in where Amazon sent it…")
        return "approval"
    return f"a page at {urlparse(page.url).path}"


def _signed_in(session: Session, context: Any, page: Any) -> bool:
    """Amazon's signed-in cookies are set, and it isn't holding the account behind a checkpoint."""
    names = {c["name"] for c in context.cookies() if c["domain"].lstrip(".").endswith(_site(session))}
    if not all(n in names for n in session.config.constants.COOKIES_SET_WHEN_AUTHENTICATED):
        return False
    return not urlparse(page.url).path.startswith("/checkpoint") and not page.locator(CHECKPOINT_FORM).count()


def _site(session: Session) -> str:
    return (urlparse(session.config.constants.BASE_URL).hostname or "").removeprefix("www.")


def _take_cookies(session: Session, context: Any) -> None:
    jar = session.session.cookies
    jar.clear()
    for c in context.cookies():
        if c["domain"].lstrip(".").endswith(_site(session)):
            jar.set(
                c["name"],
                c["value"],
                domain=c["domain"],
                path=c.get("path", "/"),
                secure=c.get("secure", False),
                expires=int(c["expires"]) if c.get("expires", -1) > 0 else None,
            )
    with cookies_file_lock:
        session._write_cookie_jar()


def _heading(page: Any) -> str:
    try:
        for selector in ("h1", "h2", "h4"):
            found = page.locator(selector).first
            if found.count() and (text := " ".join(found.inner_text(timeout=1000).split())):
                return text[:200]
        return page.title() or urlparse(page.url).path
    except Exception:
        return urlparse(page.url).path


def _alert(page: Any) -> str | None:
    try:
        found = page.locator(".a-alert-content:visible").first
        return " ".join(found.inner_text(timeout=1000).split())[:200] if found.count() else None
    except Exception:
        return None


def _keep_page(session: Session, page: Any, name: str) -> None:
    """The page a sign-in stopped on, for whoever looks into it (on the server, beside the kept
    session: it may show the account's email)."""
    if page is None:
        return
    try:
        directory = session.config.output_dir
        os.makedirs(directory, mode=0o700, exist_ok=True)
        page.screenshot(path=os.path.join(directory, f"{name}.png"), full_page=True)
        with open(os.path.join(directory, f"{name}.html"), "w", encoding="utf-8") as f:
            f.write(page.content())
        log.info("the sign-in page it stopped on is kept as %s.png and .html in %s", name, directory)
    except Exception:
        log.warning("couldn't keep the sign-in page", exc_info=True)


def read_window(connection: dict[str, Any], today: datetime.date) -> tuple[datetime.date, datetime.date]:
    """Where a sync starts (`sync_from`, else 30 days ago) and how far back it reads: back to the
    start once (the first sweep: a new sign-in, or `sync_from` changed), after that only
    `BACK_READ_DAYS` before the last sync."""
    start = datetime.date.fromisoformat(connection["sync_from"]) if connection["sync_from"] else today - datetime.timedelta(days=30)
    if not (connection.get("read_back_to") and connection.get("last_sync_at")):
        return start, start
    last = datetime.datetime.fromisoformat(connection["last_sync_at"]).date()
    return start, max(start, last - datetime.timedelta(days=BACK_READ_DAYS))


def belongs(last4: str | None, include: set[str], exclude: set[str]) -> bool:
    """Whether a charge is the book's, by its card: one of the cards included (any card, if none
    is), and not one excluded. One with no card (a gift card or points paid all of it) is kept:
    it's likely wanted, and nothing else could tell (Kael)."""
    if not last4:
        return True
    if last4 in exclude:
        return False
    return not include or last4 in include


def money(value: float | int | Decimal | None) -> str | None:
    if value is None:
        return None
    return str(Decimal(str(value)).quantize(Decimal("0.01")))


def _config(directory: str) -> AmazonOrdersConfig:
    os.makedirs(directory, mode=0o700, exist_ok=True)
    return AmazonOrdersConfig(
        config_path=os.path.join(directory, "config.yml"),  # never written: everything is passed in
        data={
            "cookie_jar_path": os.path.join(directory, "cookies.json"),
            "output_dir": os.path.join(directory, "output"),
            "request_timeout": 30,
            "thread_pool_size": 2,
            "warn_on_missing_required_field": True,
        },
    )


def marked_eligible(parsed: Any) -> bool:
    """Whether Amazon marks an item (its element, amazon-orders' `Item.parsed`) FSA or HSA
    eligible: its `HEALTH_BENEFIT` block says so."""
    block = parsed.select_one(HEALTH_BENEFIT) if parsed is not None else None
    return bool(block and ELIGIBLE.search(block.get_text(" ", strip=True)))


def eligible_amount(parsed: Any) -> str | None:
    """The order's summary's eligible amount ("FSA or HSA eligible: (inc. tax and shipping)"),
    if it has one."""
    for label in parsed.select(".od-line-item-row-label") if parsed is not None else []:
        if FSA_HSA.search(label.get_text(" ", strip=True)):
            value = label.find_next_sibling()
            number = re.search(r"-?[\d,]+\.\d{2}", value.get_text(" ", strip=True)) if value else None
            return money(Decimal(number.group().replace(",", ""))) if number else None
    return None


def invoice_path(data_dir: str, book: str, number: str) -> str | None:
    """Where an order's invoice is kept (a PDF, HSA tracking's documentation), beside the book's
    Amazon session; None for a number that can't be a file's name."""
    if not ORDER_NUMBER.fullmatch(number):
        return None
    return os.path.join(data_dir, "amazon", book, "invoices", f"{number}.pdf")


def invoiced(data_dir: str, book: str, numbers: set[str]) -> set[str]:
    """Which of these orders have their invoice kept."""
    return {n for n in numbers if (path := invoice_path(data_dir, book, n)) and os.path.exists(path)}


def _only_looks(route: Any) -> None:
    """Let an invoice's page load its pictures and styles from Amazon's image hosts, and nothing
    else: none of its scripts run, and it asks Amazon's pages for nothing."""
    request = route.request
    host = urlparse(request.url).hostname or ""
    if request.resource_type in ("image", "stylesheet", "font") and host.endswith(IMAGE_HOSTS):
        route.continue_()
    else:
        route.abort()


def save_invoices(session: Session, data_dir: str, book: str, numbers: list[str], step: Callable[[str], None]) -> int:
    """Keep Amazon's printable invoice of each order in `numbers` as a PDF (`invoice_path`), for
    the transactions its charges are read into (HSA tracking: what an HSA or FSA asks for). The
    page is read with the session, as amazon-orders reads an order's, then printed in a headless
    Chromium (`_only_looks`). One that can't be saved is logged and left for the next sync.
    Returns how many were saved."""
    if not numbers:
        return 0
    base = session.config.constants.BASE_URL.rstrip("/") + "/"
    saved = 0
    with sync_playwright() as pw:
        ensure_browser(pw, step)
        browser = pw.chromium.launch(headless=True, channel="chromium", args=BROWSER_ARGS)
        try:
            page = browser.new_page()
            page.route("**/*", _only_looks)
            for n, number in enumerate(numbers, start=1):
                path = invoice_path(data_dir, book, number)
                if path is None:
                    continue
                step(f"Saving invoice {n} of {len(numbers)}…")
                try:
                    response = session.get(f"{session.config.constants.ORDER_INVOICE_URL}?orderID={number}")
                    html = response.response.text
                    if number not in html or 'name="email"' in html or "ap_email" in html:
                        raise AmazonOrdersError("Amazon didn't show its invoice")
                    html = re.sub(r"(<head[^>]*>)", rf'\1<base href="{base}">', html, count=1, flags=re.I)
                    page.set_content(html, wait_until="load", timeout=INVOICE_TIMEOUT_MS)
                    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
                    page.pdf(path=f"{path}.part", format="Letter", print_background=True)
                    os.replace(f"{path}.part", path)
                    saved += 1
                except (AmazonOrdersError, PlaywrightError, OSError) as e:
                    log.warning("book %s: order %s's invoice couldn't be saved: %s", book, number, e)
                time.sleep(ORDER_PAUSE_SECONDS)
        finally:
            browser.close()
    return saved


def _order_data(order: Any) -> dict[str, Any]:
    def item(i: Any) -> dict[str, Any]:
        return {
            "title": i.title,
            "quantity": i.quantity,
            "price": money(i.price),
            "asin": getattr(i, "asin", None),
            "link": i.link,
            "hsa_fsa_eligible": marked_eligible(getattr(i, "parsed", None)),
        }

    fields = [
        "grand_total", "subtotal", "shipping_total", "free_shipping", "promotion_applied", "coupon_savings",
        "reward_points", "subscription_discount", "multibuy_discount", "amazon_discount", "gift_card",
        "gift_wrap", "total_before_tax", "estimated_tax", "refund_total",
    ]
    placed = order.order_placed_date
    return {
        "order_number": order.order_number,
        "placed": placed.isoformat() if isinstance(placed, datetime.date) else placed,
        "link": order.order_details_link,
        "payment_method": order.payment_method,
        "last4": order.payment_method_last_4,
        "cancelled": getattr(order, "cancelled", False),
        "whole_foods": getattr(order, "is_whole_foods", False),
        "totals": {
            **{f: money(getattr(order, f, None)) for f in fields},
            "hsa_fsa_eligible": eligible_amount(getattr(order, "parsed", None)),
        },
        "items": [item(i) for i in order.items or []],
        "shipments": [
            {
                "id": getattr(s, "shipment_id", None),
                "status": s.delivery_status,
                "items": [item(i) for i in s.items or []],
            }
            for s in order.shipments or []
        ],
        "parse_failures": [str(f) for f in getattr(order, "parse_failures", [])][:10],
    }


def _charge_rows(transactions: list[Any]) -> list[dict[str, Any]]:
    """Amazon's charges as rows. A charge has no ID of its own, so it's its date, amount, card and
    order, and which of identical ones it is."""
    seen: dict[str, int] = {}
    rows = []
    for t in transactions:
        date = t.completed_date.isoformat()
        amount = money(t.grand_total)
        base = f"{date}|{amount}|{t.payment_method_last_4}|{t.order_number}"
        n = seen.get(base, 0)
        seen[base] = n + 1
        rows.append(
            {
                "id": hashlib.sha1(f"{base}|{n}".encode()).hexdigest()[:16],
                "date": date,
                "amount": amount,
                "payment_method": t.payment_method,
                "last4": t.payment_method_last_4,
                "order_number": t.order_number,
                "seller": t.seller,
                "order_link": t.order_details_link,
            }
        )
    return rows


def redated(kept: list[dict[str, Any]], rows: list[dict[str, Any]], since: datetime.date) -> dict[str, str]:
    """Charges Amazon has dated anew since they were kept, as {the listed row's ID: the kept
    charge's}. A charge's ID is made from its date, so one whose date moved reads as a new charge,
    and was itemized into the book a second time (2026-11-21: four of Kael's did). A kept charge
    this read should have listed (dated after `since`) and didn't is the listed one of the same
    order, amount and card nearest it in date, within `REDATED_DAYS`, that no other has taken.
    That one may be kept too, under its new date's ID (read before this was caught): it's the
    same charge all the same, and the earlier ID stays.

    One kept on or before `since` may not have been read at all, so a listed one nearby isn't it;
    but one listed on its very date is (2026-12-04: a charge dated anew keeps its first date's ID
    with its new date, and on the day the window starts at that date, it was listed under the new
    date's ID, missed, and itemized again). Pass the charges kept from `REDATED_DAYS` before
    `since`."""
    listed = {r["id"] for r in rows}
    taken: set[str] = set()
    moves: dict[str, str] = {}
    for k in sorted(kept, key=lambda k: (k["date"], k["id"])):
        if k["id"] in listed or not k["order_number"]:
            continue
        near = REDATED_DAYS if k["date"] > since.isoformat() else 0
        day = datetime.date.fromisoformat(k["date"])
        twins = sorted(
            (abs((datetime.date.fromisoformat(r["date"]) - day).days), r["id"])
            for r in rows
            if r["id"] not in taken
            and (r["order_number"], r["amount"], r["last4"]) == (k["order_number"], k["amount"], k["last4"])
            and abs((datetime.date.fromisoformat(r["date"]) - day).days) <= near
        )
        if twins:
            taken.add(twins[0][1])
            moves[twins[0][1]] = k["id"]
    return moves


def session_dir(data_dir: str, login: dict[str, Any] | None, book: str) -> str:
    """Where Amazon's session is kept: with the person's sign-in (shared connections), or, for a
    book's own from before, beside the book."""
    if login and login.get("id"):
        return os.path.join(data_dir, "amazon", "logins", login["id"])
    return os.path.join(data_dir, "amazon", book)


def move_session(data_dir: str, book: str, login_id: str) -> None:
    """A book's own sign-in became a person's (`Db.adopt`): its session goes with it, so the
    next sync needn't sign in again. Its invoices stay the book's."""
    source = os.path.join(data_dir, "amazon", book)
    target = os.path.join(data_dir, "amazon", "logins", login_id)
    os.makedirs(target, mode=0o700, exist_ok=True)
    for name in ("cookies.json", "output"):
        if os.path.exists(os.path.join(source, name)):
            os.replace(os.path.join(source, name), os.path.join(target, name))


def logged_in(data_dir: str, book: str, login: dict[str, Any], step: Callable[[str], None]) -> Session:
    """An Amazon session as `login` (the sign-in the book uses): its kept one if Amazon still takes
    it, else logged in again. Raises NeedsPerson or AmazonOrdersAuthError."""
    directory = session_dir(data_dir, login, book)
    config = _config(directory)
    session = Session(

        login["email"],
        seal.unseal(login["password"]),
        otp_secret_key=seal.unseal(login["otp_secret"]) if login["otp_secret"] else None,
        io=NoPrompts(),
        config=config,
        step=step,
    )

    step("Logging in to Amazon…")
    if session.auth_cookies_stored():
        try:
            valid = session.check_session(verify=True)
        except AmazonOrdersError as e:
            log.info("book %s: couldn't check the kept Amazon session (%s)", book, e)
            valid = False
        if not valid:
            log.info("book %s: logging in to Amazon again", book)
            session.logout()
    session.login()
    log.info("book %s: logged in to Amazon", book)

    return session


def fetch_invoice(db: Db, data_dir: str, book: str, login: dict[str, Any] | None, number: str) -> str:
    """An order's invoice, on demand (Kael, 2026-12-21: "an attach invoice button that gets the
    invoice on-demand"): the one kept if there is one, else read from Amazon now, kept and
    returned (its path). Only the book's own orders. Raises LookupError for an order the book
    doesn't have or whose invoice Amazon didn't show, and as `logged_in` does."""
    path = invoice_path(data_dir, book, number)
    if path is None or number not in db.order_numbers(book):
        raise LookupError("that isn't one of this book's Amazon orders")
    if os.path.exists(path):
        return path
    if not login or not login["email"] or not login["password"]:
        raise AmazonOrdersAuthError("Set the Amazon account's email and password first.")
    session = logged_in(data_dir, book, login, lambda _text: None)
    if not save_invoices(session, data_dir, book, [number], lambda _text: None):
        raise LookupError("Amazon didn't show that order's invoice; try again later")
    return path


def sync(db: Db, data_dir: str, book: str, step: Callable[[str], None], login: dict[str, Any] | None) -> dict[str, Any]:
    """Log in as `login` (the sign-in the book uses), read the charges since `sync_from` and the
    orders behind them, and keep them for the book. Returns counts; raises NeedsPerson,
    AmazonOrdersAuthError (Amazon refused the login) or AmazonOrdersError."""
    connection = db.connection(book)
    if not connection or not login or not login["email"] or not login["password"]:
        raise AmazonOrdersAuthError("Set the Amazon account's email and password first.")
    session = logged_in(data_dir, book, login, step)

    today = datetime.date.today()
    start, since = read_window(connection, today)
    days = max((today - since).days, 1)
    step(f"Reading Amazon's charges since {since.isoformat()}…")
    transactions = AmazonTransactions(session).get_transactions(
        days=days, progress=lambda n: step(f"Reading Amazon's charges since {since.isoformat()}… {n} so far")
    )
    rows = _charge_rows(transactions)
    db.put_cards(book, rows)
    include = set(json.loads(connection["include_cards"] or "[]"))
    exclude = set(json.loads(connection["exclude_cards"] or "[]"))
    mine = [r for r in rows if belongs(r["last4"], include, exclude)]
    # A charge Amazon has dated anew keeps the ID it was kept under, so the book sees it once.
    kept = db.kept_charges(book, (since - datetime.timedelta(days=REDATED_DAYS)).isoformat())
    moves = redated(kept, mine, since)
    for r in mine:
        r["id"] = moves.get(r["id"], r["id"])
    new_charges = db.put_charges(book, mine, merged=list(moves))
    pruned = db.prune(book, lambda last4: belongs(last4, include, exclude))
    log.info(
        "book %s: %d charges read, %d the book's (%d new, %d dated anew), %d kept before no longer the book's",
        book, len(rows), len(mine), new_charges, len(moves), pruned,
    )
    rows = mine

    known = db.order_numbers(book)
    recent = (today - datetime.timedelta(days=RECENT_DAYS)).isoformat()
    # And, once, every order kept before items' FSA or HSA marks were read (HSA tracking).
    wanted = sorted(
        {r["order_number"] for r in rows if r["order_number"] and (r["order_number"] not in known or r["date"] >= recent)}
        | db.unmarked_orders(book)
    )
    orders = AmazonOrders(session)
    failed: list[str] = []
    for n, number in enumerate(wanted, start=1):
        step(f"Reading order {n} of {len(wanted)}…")
        try:
            order = orders.get_order(number)
            data = _order_data(order)
            db.put_order(book, number, data["placed"], data)
        except AmazonOrdersError as e:
            log.warning("book %s: order %s couldn't be read: %s", book, number, e)
            failed.append(f"{number}: {e}")
        time.sleep(ORDER_PAUSE_SECONDS)
    if since == start:
        db.set_read_back(book, start.isoformat())
    # Each order with an item an HSA or FSA can pay for keeps its invoice, once (HSA tracking).
    eligible = db.eligible_orders(book)
    missing = sorted(eligible - invoiced(data_dir, book, eligible))
    invoices = save_invoices(session, data_dir, book, missing, step)
    return {
        "charges": len(rows),
        "new_charges": new_charges,
        "other_cards": len(transactions) - len(rows),
        "orders": len(wanted) - len(failed),
        "failed": failed,
        "invoices": invoices,
    }

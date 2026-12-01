"""Playwright's Chromium is downloaded the first time a sign-in needs it (the desktop app's), and
left alone where it's there already (the server's image)."""

from types import SimpleNamespace

from shops.amazon import ensure_browser


def browser_at(path):
    return SimpleNamespace(chromium=SimpleNamespace(executable_path=str(path)))


def test_a_browser_already_there_is_used_as_it_is(tmp_path):
    chrome = tmp_path / "chrome"
    chrome.write_text("")
    steps, installs = [], []
    ensure_browser(browser_at(chrome), steps.append, lambda: installs.append(1))
    assert steps == [] and installs == []


def test_a_missing_browser_is_downloaded_once_saying_so(tmp_path):
    steps, installs = [], []
    ensure_browser(browser_at(tmp_path / "none"), steps.append, lambda: installs.append(1))
    assert installs == [1]
    assert steps == ["Downloading the browser Amazon's sign-in needs (once: a few hundred MB)…"]

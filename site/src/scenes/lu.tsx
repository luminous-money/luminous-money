import { Bar, Collapse, Field, Stage, Stream, Window, type Act } from '../kit'
import { Masthead, PhoneScreen, money } from '../parts'
import type { SceneProps } from './types'
import './lu.css'

// Lu, the assistant in the app: on Restaurants' page, the circle in the corner opens Lu beside
// the page (a full-screen sheet on the phone), with the page it's on as a chip. Asked to tag the
// Kin Soy dinners, it changes both, as the person, and the page behind shows the tags arrive;
// then it answers, with the app's own budget bar for Restaurants. The figures are the reports
// scene's October (Restaurants $336.15 of $400, Kin Soy $53.15 on Oct 28).
//
// Real strings: the page's title and account, the rows' payees, "Ask Lu…", the page chip, the
// question, "Changed transaction" (Lu's line for each edit), the answer, the budget block.

type S = { open: boolean; draft: string; sent: boolean; did: number; words: number; block: boolean }

const Q = 'Tag the Kin Soy dinners #date-night'
const A = 'Done: #date-night is on both Kin Soy dinners in October, $100.45 together.'
const WORDS = A.split(' ').length

const ROWS = [
  { when: 'Oct 28', payee: 'Kin Soy', amount: 53.15, tag: 1 },
  { when: 'Oct 24', payee: 'Bella Cucina', amount: 68.4 },
  { when: 'Oct 19', payee: 'Taqueria Luna', amount: 22.8 },
  { when: 'Oct 12', payee: 'Kin Soy', amount: 47.3, tag: 2 },
  ]

const initial: S = { open: false, draft: '', sent: false, did: 0, words: 0, block: false }
const POSTER: S = { open: true, draft: '', sent: true, did: 2, words: WORDS, block: true }

async function script(a: Act<S>) {
  await a.wait(900)
  a.mark('open')
  await a.click('circle')
  a.put({ open: true })
  await a.wait(700)
  a.mark('ask')
  await a.type('draft', Q, { interval: 40 })
  await a.wait(350)
  a.put({ sent: true, draft: '' })
  await a.wait(900)
  a.mark('did')
  a.put({ did: 1 })
  await a.wait(450)
  a.put({ did: 2 })
  await a.wait(500)
  a.mark('answer')
  for (let w = 1; w <= WORDS; w++) {
    a.put({ words: w })
    await a.wait(45)
  }
  await a.wait(300)
  a.put({ block: true })
  await a.wait(3000)
  a.mark('end')
}

/** Lu's circle: white, the accent ring, its mark. */
function Circle() {
  return (
    <span className="lu-circle" data-target="circle">
      <LuMark size={24} />
    </span>
  )
}

/** Lu's mark, as the app draws it. */
function LuMark({ size }: { size: number }) {
  return (
    <svg viewBox="1.6 2.6 13.9 10.1" width={size} height={size * 0.73} aria-hidden>
      <path
        fill="currentColor"
        d="M3.261 12.273Q2.692 12.273 2.351 11.931Q2.009 11.59 2.009 11.021V3.806Q2.009 3.419 2.271 3.237Q2.533 3.055 2.829 3.055Q3.124 3.055 3.363 3.237Q3.602 3.419 3.602 3.806V10.27Q3.602 10.611 3.739 10.736Q3.875 10.862 4.194 10.862H6.538Q6.903 10.862 7.073 11.089Q7.244 11.317 7.244 11.567Q7.244 11.84 7.073 12.056Q6.903 12.273 6.538 12.273Z M13.548 6.31Q13.548 5.991 13.765 5.775Q13.981 5.558 14.322 5.558Q14.641 5.558 14.869 5.775Q15.096 5.991 15.096 6.31V9.519Q15.096 10.884 14.231 11.635Q13.366 12.386 11.796 12.386Q10.227 12.386 9.362 11.635Q8.497 10.884 8.497 9.519V6.31Q8.497 5.991 8.725 5.775Q8.952 5.558 9.271 5.558Q9.612 5.558 9.829 5.775Q10.045 5.991 10.045 6.31V9.405Q10.045 10.179 10.5 10.577Q10.955 10.975 11.796 10.975Q12.638 10.975 13.093 10.577Q13.548 10.179 13.548 9.405Z"
      />
    </svg>
  )
}

function Page({ s }: { s: S }) {
  return (
    <div className="lx-page lm-page" data-crop>
      <Masthead />
      <div className="lx-body" data-crop>
        <div className="lm-crumb">Accounts</div>
        <div className="lm-h1">Restaurants</div>
        <div className="lm-sub">Expenses:Food:Restaurants</div>
        <div className="lm-card lx-rows">
          {ROWS.map((r, i) => (
            <div key={i} className="lx-row">
              <span className="lx-who">
                <span className="lx-payee">{r.payee}</span>
                <span className="lx-meta">
                  <span className="lx-when">{r.when}</span>
                  {r.tag && <span className="lx-tag" data-on={s.did >= r.tag || undefined}>#date-night</span>}
                </span>
              </span>
              <span className="lm-amt lx-amt">{money(r.amount)}</span>
            </div>
          ))}
          {[0, 1].map((i) => (
            <div key={`f${i}`} className="lx-row" aria-hidden>
              <span className="lx-who">
                <Bar w={i ? 96 : 120} h={9} tone={2} />
                <Bar w={42} h={7} tone={1} />
              </span>
              <Bar w={52} h={9} tone={2} className="lx-amt" />
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}

function Panel({ s }: { s: S }) {
  return (
    <div className="lx-panel" data-open={s.open || undefined}>
      <div className="lx-head">
        <span className="lx-head__mark"><LuMark size={18} /></span>
        <span className="lx-head__title">New chat</span>
        <span className="lx-head__close">✕</span>
      </div>
      <div className="lx-events">
        <Collapse open={s.sent} reveal="drop" from="below">
          <div className="lx-you"><p>Tag the Kin Soy dinners <span>#date-night</span></p></div>
        </Collapse>
        {[1, 2].map((n) => (
          <Collapse key={n} open={s.did >= n}>
            <div className="lx-did">✓ Changed transaction</div>
          </Collapse>
        ))}
        <Collapse open={s.words > 0}>
          <Stream className="lx-said" text={A} count={s.words} mark={(w) => w.startsWith('#')} />
        </Collapse>
        <Collapse open={s.block}>
          <div className="lx-budget">
            <strong>Restaurants</strong>
            <span className="lx-budget__top">
              <span className="lm-amt">{money(336.15)}</span>
              <span className="lx-of"> of {money(400, false)} in October</span>
            </span>
            <span className="lx-left">{money(63.85)} left</span>
            <span className="lx-track"><span className="lx-fill" style={{ transform: `scaleX(${336.15 / 400})` }} /></span>
          </div>
        </Collapse>
      </div>
      <div className="lx-compose">
        <span className="lx-chip">Restaurants</span>
        <Field className="lx-field" value={s.draft} placeholder="Ask Lu…" focused={s.open && !s.sent} />
      </div>
    </div>
  )
}

export default function LuScene({ play = 'once' }: SceneProps) {
  return (
    <Stage<S>
      width={640}
      height={600}
      compact={{ below: 600, width: 358, height: 520 }}
      initial={initial}
      poster={POSTER}
      script={script}
      play={play}
      cursor={{ at: { wide: { x: 360, y: 560 }, compact: { x: 200, y: 520 } } }}
      className="lm lm-lu"
    >
      {(s, _rect, layout) =>
        layout === 'compact' ? (
          <PhoneScreen className="lx-phone">
            <div className="lx-app" data-crop>
              <Page s={s} />
              <Circle />
              <Panel s={s} />
            </div>
          </PhoneScreen>
        ) : (
          <Window url="books.example.com" urlShape="pill" className="lm-browser lx-win">
            <div className="lx-app" data-open={s.open || undefined}>
              <Page s={s} />
              <Circle />
              <Panel s={s} />
            </div>
          </Window>
        )
      }
    </Stage>
  )
}

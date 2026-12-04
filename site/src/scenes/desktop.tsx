import { Check } from 'lucide-react'
import { Bar, Button, Collapse, Phone, Stage, States, Window, type Act } from '../kit'
import { Logo, Masthead, PhoneScreen, money } from '../parts'
import type { SceneProps } from './types'
import './desktop.css'

// The desktop app, and a phone paired with it: the app's Settings on the computer, at Remote
// access, connected to the relay, and the phone on the relay's page, not paired yet. Pair a
// device shows a QR code; Scan the code on the phone pairs it through the relay; it says so and
// opens the books, while Settings lists it. Wide, the window is the hero and the phone straddles
// its right side; compact, the phone is the hero and Settings' card sits over its foot.
//
// Real strings: the relay's "This browser isn't paired yet", its line's first sentence and Scan
// the code; the Settings card (Remote access, its line, "Connected to relay.luminous.money.",
// Devices, "No devices yet: pair your phone.", Pair a device, "Scan this with your phone's
// camera.", "Waiting for your phone…", "Paired: …"), the relay's page ("Pairing…", "Paired with
// your computer", Open Luminous Money), the app's home (Budgets).

type S = { qr: boolean; phone: 'unpaired' | 'working' | 'paired'; app: boolean }

const initial: S = { qr: false, phone: 'unpaired', app: false }
const POSTER: S = { qr: true, phone: 'paired', app: true }

async function script(a: Act<S>) {
  await a.wait(900)
  a.mark('pair')
  await a.click('pair')
  a.put({ qr: true })
  await a.wait(1100)
  a.mark('scan')
  await a.click('scan')
  a.put({ phone: 'working' })
  await a.wait(1700)
  a.mark('paired')
  a.put({ phone: 'paired' })
  await a.wait(1500)
  a.mark('open')
  await a.click('open')
  a.put({ app: true })
  await a.wait(3000)
  a.mark('end')
}

// A pairing code: finder squares in three corners, modules from a fixed pattern
const N = 25
function qrCell(x: number, y: number) {
  const finder = (fx: number, fy: number) => x >= fx && x < fx + 7 && y >= fy && y < fy + 7
  for (const [fx, fy] of [[0, 0], [N - 7, 0], [0, N - 7]] as const) {
    if (finder(fx, fy)) {
      const dx = x - fx, dy = y - fy
      const ring = dx === 0 || dx === 6 || dy === 0 || dy === 6
      const core = dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4
      return ring || core
    }
  }
  if ((x === 7 || x === N - 8) && (y < 8 || y > N - 9)) return false
  if ((y === 7 || y === N - 8) && (x < 8 || x > N - 9)) return false
  let h = Math.imul((x + 1) ^ ((y + 1) << 8), 0x9e3779b1)
  h ^= h >>> 15
  h = Math.imul(h, 0x85ebca77)
  h ^= h >>> 13
  return ((h >>> 0) & 7) < 4
}
const CELLS: [number, number][] = []
for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) if (qrCell(x, y)) CELLS.push([x, y])

function Qr() {
  return (
    <svg className="dk-qr" viewBox={`-2 -2 ${N + 4} ${N + 4}`} aria-hidden>
      <rect x={-2} y={-2} width={N + 4} height={N + 4} fill="#fff" />
      {CELLS.map(([x, y]) => <rect key={`${x}-${y}`} x={x} y={y} width={1.04} height={1.04} fill="#111827" />)}
    </svg>
  )
}

function Settings({ s }: { s: S }) {
  return (
    <div className="dk-settings">
      <div className="dk-top">
        <Logo size={26} />
        <span className="dk-h1">Settings</span>
      </div>
      <div className="dk-card">
        <div className="dk-h2">Remote access</div>
        <p className="dk-muted">Use Luminous Money from your phone, anywhere, while this computer is on and awake.</p>
        <p className="dk-status"><span className="dk-dot" />Connected to relay.luminous.money.</p>
        <div className="dk-h3">Devices</div>
        <States
          className="dk-devices"
          value={s.phone === 'paired' ? 'one' : 'none'}
          states={{
            none: <p className="dk-muted">No devices yet: pair your phone.</p>,
            one: (
              <div className="dk-device">
                <span className="dk-device__name">My phone</span>
                <span className="dk-muted">through the relay · used just now</span>
              </div>
            ),
          }}
        />
        <div className="dk-actions">
          <Button className="lm-btn" data-target="pair">Pair a device</Button>
        </div>
        <Collapse open={s.qr}>
          <div className="dk-pairing">
            <Qr />
            <div className="dk-pairing__text">
              <p className="dk-strong">Scan this with your phone&apos;s camera.</p>
              <States
                className="dk-said"
                value={s.phone === 'paired' ? 'paired' : 'waiting'}
                states={{
                  waiting: <span className="dk-muted">Waiting for your phone…</span>,
                  paired: <span className="dk-good">Paired: My phone.</span>,
                }}
              />
            </div>
          </div>
        </Collapse>
      </div>
    </div>
  )
}

function Screen({ s }: { s: S }) {
  return (
    <div className="dk-screen">
      <div className="dk-relay" data-gone={s.app || undefined}>
        <div className="dk-relay__head">
          <Logo size={22} />
          <span>Luminous Money</span>
        </div>
        <States
          className="dk-relay__body"
          value={s.phone}
          states={{
            unpaired: (
              <div className="dk-unpaired">
                <span className="dk-unpaired__title">This browser isn&apos;t paired yet</span>
                <span className="dk-paired__line">This relay connects your phone to Luminous Money running on your computer or home server.</span>
                <Button className="lm-btn dk-scan" variant="primary" data-target="scan">Scan the code</Button>
              </div>
            ),
            working: (
              <div className="dk-working">
                <span className="dk-spinner" />
                <span>Pairing…</span>
              </div>
            ),
            paired: (
              <div className="dk-paired">
                <span className="dk-tick"><Check size={20} strokeWidth={3} /></span>
                <span className="dk-paired__title">Paired with your computer</span>
                <span className="dk-paired__line">This device has a key of its own now.</span>
                <Button className="lm-btn dk-open" variant="primary" data-target="open">Open Luminous Money</Button>
              </div>
            ),
          }}
        />
      </div>
      <div className="dk-app lm-page" data-on={s.app || undefined}>
        <Masthead />
        <div className="dk-app__body">
          <div className="lm-card dk-app__card">
            <div className="lm-section">Budgets</div>
            {[
              { name: 'Groceries', spent: 612, of: 800 },
              { name: 'Restaurants', spent: 336.15, of: 400 },
            ].map((b) => (
              <div key={b.name} className="dk-budget">
                <span className="dk-budget__top">
                  <span>{b.name}</span>
                  <span className="lm-amt">{money(b.spent, b.spent % 1 !== 0)}<span className="dk-of"> of {money(b.of, false)}</span></span>
                </span>
                <span className="dk-track"><span className="dk-fill" style={{ transform: `scaleX(${b.spent / b.of})` }} /></span>
              </div>
            ))}
          </div>
          <div className="lm-card dk-app__card">
            <div className="lm-section">Goals</div>
            {[
              { name: 'Emergency', have: 8000, target: 10000 },
              { name: 'Vacation', have: 1750, target: 3000 },
            ].map((g) => (
              <div key={g.name} className="dk-budget">
                <span className="dk-budget__top">
                  <span>{g.name}</span>
                  <span className="lm-amt">{money(g.have, false)}</span>
                </span>
                <span className="dk-track"><span className="dk-fill" style={{ transform: `scaleX(${g.have / g.target})` }} /></span>
              </div>
            ))}
          </div>
          <div className="lm-card dk-app__card" aria-hidden>
            <Bar w={64} h={7} tone={2} />
            <Bar w="78%" h={9} tone={1} />
            <Bar w="56%" h={9} tone={1} />
          </div>
        </div>
      </div>
    </div>
  )
}

export default function DesktopScene({ play = 'once' }: SceneProps) {
  return (
    <Stage<S>
      width={640}
      height={600}
      compact={{ below: 600, width: 358, height: 560 }}
      initial={initial}
      poster={POSTER}
      script={script}
      play={play}
      cursor={{ at: { wide: { x: 300, y: 560 }, compact: { x: 200, y: 500 } } }}
      className="lm lm-desktop"
    >
      {(s, _rect, layout) =>
        layout === 'wide' ? (
          <>
            <Window className="dk-win">
              <Settings s={s} />
            </Window>
            <div className="dk-phone-slot">
              <Phone width={290} className="dk-phone" wallpaper="#ffffff">
                <Screen s={s} />
              </Phone>
            </div>
          </>
        ) : (
          <>
            <PhoneScreen className="dk-bare" wallpaper="#ffffff">
              <Screen s={s} />
            </PhoneScreen>
            <div className="dk-sat">
              <Settings s={s} />
            </div>
          </>
        )
      }
    </Stage>
  )
}

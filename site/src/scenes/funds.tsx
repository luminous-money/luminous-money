import { ChevronDown } from 'lucide-react'
import { Button, Count, Field, Phone, Stage, type Act } from '../kit'
import { Masthead, PhoneScreen, money } from '../parts'
import type { SceneProps } from './types'
import './funds.css'

// Goals on a phone: what's set aside and for what, beside what isn't (Unallocated). Move money
// opens the dialog, from Unallocated to Vacation; $500 is typed and moved, and Vacation's bar
// fills while Unallocated goes down by as much.
//
// Real strings: Goals and its line, Move money and New goal, In funds and Unallocated, the three
// goals with "… to go · target …", the dialog's From, To, Amount, Cancel and Move.

type S = { open: boolean; amount: string; moved: boolean }

const initial: S = { open: false, amount: '', moved: false }
const POSTER: S = { open: false, amount: '500', moved: true }

const GOALS = [
  { name: 'Emergency', have: 8000, target: 10000 },
  { name: 'Vacation', have: 1250, target: 3000, to: true },
  { name: 'New car', have: 4600, target: 20000 },
]
const UNALLOCATED = 3420.16
const IN_FUNDS = GOALS.reduce((n, g) => n + g.have, 0)

async function script(a: Act<S>) {
  await a.wait(1000)
  a.mark('move-money')
  await a.click('move-money')
  a.put({ open: true })
  await a.wait(700)
  await a.click({ at: 'amount', x: 0.5, y: 0.5 })
  await a.type('amount', '500', { interval: 140 })
  await a.wait(400)
  a.mark('move')
  await a.click('move')
  a.put({ open: false })
  await a.wait(250)
  a.put({ moved: true })
  await a.wait(3000)
  a.mark('end')
}

export default function FundsScene({ play = 'once' }: SceneProps) {
  return (
    <Stage<S>
      width={640}
      height={600}
      compact={{ below: 600, width: 358, height: 460 }}
      initial={initial}
      poster={POSTER}
      script={script}
      play={play}
      cursor={{ at: { wide: { x: 470, y: 560 }, compact: { x: 280, y: 430 } }, style: 'touch' }}
      className="lm lm-funds"
    >
      {(s, _rect, layout) => {
        const moved = s.moved ? 500 : 0
        const screen = (
          <div className="fd-app lm-page">
            <Masthead />
            <div className="fd-body" data-crop>
              <div className="lm-h1">Goals</div>
              <div className="lm-sub">Money set aside, and what it&apos;s for</div>
              <div className="fd-actions">
                <Button className="lm-btn" data-target="move-money">Move money</Button>
                <Button className="lm-btn" variant="primary">New goal</Button>
              </div>

              <div className="lm-card fd-totals">
                <div className="fd-total">
                  <span className="fd-total__label">In funds</span>
                  <span className="lm-amt"><Count value={IN_FUNDS + moved} format={(n) => money(n)} duration={800} /></span>
                </div>
                <div className="fd-total">
                  <span className="fd-total__label">Unallocated</span>
                  <span className="lm-amt"><Count value={UNALLOCATED - moved} format={(n) => money(n)} duration={800} /></span>
                </div>
              </div>

              {GOALS.map((g) => {
                const have = g.have + (g.to ? moved : 0)
                return (
                  <div key={g.name} className="lm-card fd-goal">
                    <div className="fd-goal__top">
                      <span className="fd-goal__name">{g.name}</span>
                      <span className="lm-amt fd-goal__amt"><Count value={have} format={(n) => money(n)} duration={800} /></span>
                    </div>
                    <span className="fd-track"><span className="fd-fill" style={{ transform: `scaleX(${have / g.target})` }} /></span>
                    <span className="fd-note">
                      <Count value={g.target - have} format={(n) => money(n, false)} duration={800} /> to go · target {money(g.target, false)}
                    </span>
                  </div>
                )
              })}
            </div>

            <div className="fd-scrim" data-open={s.open || undefined} />
            <div className="fd-dialog lm-card" data-open={s.open || undefined}>
              <div className="fd-dialog__title">Move money</div>
              <div className="fd-dialog__pair">
                <Field label="From" value="Unallocated" trailing={<ChevronDown size={16} strokeWidth={2} />} />
                <Field label="To" value="Vacation" trailing={<ChevronDown size={16} strokeWidth={2} />} />
              </div>
              <Field label="Amount" value={s.amount ? `$${s.amount}` : ''} placeholder="$0.00" focused={s.open && !!s.amount} box={{ 'data-target': 'amount' }} />
              <div className="fd-dialog__actions">
                <Button className="lm-btn">Cancel</Button>
                <Button className="lm-btn" variant="primary" data-target="move">Move</Button>
              </div>
            </div>
          </div>
        )
        return layout === 'wide' ? (
          <Phone width={372} className="fd-phone" wallpaper="#f3f4f6">{screen}</Phone>
        ) : (
          <PhoneScreen>{screen}</PhoneScreen>
        )
      }}
    </Stage>
  )
}

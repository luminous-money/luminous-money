import type { Scene } from './types'
import ReviewScene from './review'
import SimplefinScene from './simplefin'
import ReceiptsScene from './receipts'
import AmazonScene from './amazon'
import AiScene from './ai'
import LuScene from './lu'
import ClaudeScene from './claude'
import ReportsScene from './reports'
import FundsScene from './funds'
import LoansScene from './loans'
import DesktopScene from './desktop'
import InstallScene from './install'

/** The features, in the order the reel and the landing page tell them. */
export const SCENES: Scene[] = [
  {
    id: 'review',
    title: 'Made for your phone',
    line: 'Review what came in with a swipe: right to confirm, left to skip. Every page is built for a phone first.',
    points: [
      "Swipe right to confirm, left to skip",
      "Select mode: tag, categorize, merge or confirm dozens at once",
      "Search and filters everywhere",
    ],
    Component: ReviewScene,
  },
  {
    id: 'simplefin',
    title: 'Live sync from your financial institutions',
    line: 'Bring your own SimpleFIN connection and banks, cards and brokerages sync every morning. Or import CSVs and skip it.',
    points: [
      "Banks, cards and brokerages through SimpleFIN Bridge",
      "One connection shared across books, account by account",
      "Matched to what's in the books, so nothing comes in twice",
    ],
    Component: SimplefinScene,
  },
  {
    id: 'receipts',
    title: 'Attach and itemize receipts',
    line: "Snap a receipt and each item becomes its own split, matched to the bank's charge for it.",
    points: [
      "Photographed, uploaded or shared from Android; the AI reads it",
      "Each item a split, with its own account",
      "Matched to the bank's or card's charge",
    ],
    Component: ReceiptsScene,
  },
  {
    id: 'amazon',
    title: 'Amazon integration',
    line: 'Amazon orders are read for you, and each charge is itemized: no more one-line mystery purchases.',
    points: [
      "The server signs in for you, its credentials sealed",
      "Each charge itemized into the card's own transaction",
      "HSA and FSA eligible items tagged, the invoice attached",
    ],
    Component: AmazonScene,
  },
  {
    id: 'ai',
    title: 'Bring your own AI',
    line: 'Add your Anthropic API key and Claude reads receipts and suggests accounts. Or leave it out: everything else works without it.',
    points: [
      "Claude, with your own Anthropic API key",
      "Your rules and history first; the AI for what's left",
      "What each request cost, shown as it goes",
    ],
    Component: AiScene,
  },
  {
    id: 'lu',
    title: 'In-app AI Assistant',
    line: 'A rich, integrated AI assistant that knows your money. Ask it anything, or have it do the work: it acts as you, and says so.',
    points: [
      "Sees the page you're on and what you've selected",
      "Answers with the app's own lists and budget bars",
      "Its changes say Lu made them, for you",
    ],
    Component: LuScene,
  },
  {
    id: 'claude',
    title: 'Full MCP server',
    line: 'Connect Claude and ask about your money in plain words, or have it categorize, tag and enter for you. It works as you, once you allow it.',
    points: [
      "Claude on the web, its apps and Claude Code",
      "Finds, categorizes, enters and reports",
      "Allowed once; disconnect it any time",
    ],
    Component: ClaudeScene,
  },
  {
    id: 'reports',
    title: 'Rich drill-down reports',
    line: "Cash flow, spending against budget, net worth. Open any line to see what it's made of, all the way to the transactions.",
    points: [
      "This month's spending against the budget, with a projection",
      "Breakdowns over any range of months, as a donut or a bar a month",
      "Down to each transaction, split by split",
    ],
    Component: ReportsScene,
  },
  {
    id: 'funds',
    title: 'Budgets and Goals',
    line: "Budgets refill every month for what you spend. Goals hold what you're saving for, and say how close each one is.",
    points: [
      "Budgets refilled each month; what's left rolls over or goes to a goal",
      "Goals with a target, holding dollars or shares",
      "An account can belong to one: the 401(k) to Retirement",
    ],
    Component: FundsScene,
  },
  {
    id: 'loans',
    title: 'Easily manage mortgages and loans',
    line: "A mortgage or a car loan, from its amortization table: what's owed, the next payment's parts, and what paying extra saves.",
    points: [
      "Declared from the lender's amortization table",
      "Principal, interest and escrow kept apart",
      "Payments counted as spending if you like",
    ],
    Component: LoansScene,
  },
  {
    id: 'desktop',
    title: 'On your computer, and your phone',
    line: 'The desktop app runs your books on your own computer, no server needed. Pair your phone and they go with you, sealed end to end.',
    points: [
      "For Linux and Apple silicon Macs: download, open, make your account",
      "Your phone reaches it anywhere through a relay that can't read it",
      "Straight to it on the same Wi-Fi",
    ],
    Component: DesktopScene,
  },
  {
    id: 'install',
    title: 'Or run it as a server',
    line: "For a household on a home server, or anyone on a public one with HTTPS: one command installs it, with Docker. Or join someone else's instance.",
    points: [
      "Install, upgrade (backing up first), back up and restore, one command each",
      "Built-in HTTPS on a public server, or a private instance for a list of emails",
      "A home server with no domain reaches phones through the relay too",
    ],
    Component: InstallScene,
  },
]

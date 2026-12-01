# Luminous Money: settings

- **The book's settings** (`read_book_settings`): its name, its time zone (what "today" is for
  schedules and budgets' periods) and the day its weeks start. A manager changes them
  (`write_book_settings`, `write_rename_book`); a writer can't.
- **The book's AI** (`read_ai_settings`, `write_ai_settings`): whether it reads receipts and
  categorizes, whether receipts are itemized, whether it may open accounts and how eagerly,
  whether it suggests tags, and guidance for it. Its key is never shown, and only the app
  changes it.
- **An account's CSV layouts** (`read_csv_layouts`, `write_csv_layouts`): how its bank's files
  are read. Change one by reading them all, fixing it, and sending them all back.
- Not here, on purpose: sharing the book (members, invitations), keys, bank and Amazon
  connections, deleting books, and the person's account. Those are done in the app.
- Every edit sends the `updated_at` it read; a 409 means it changed since: read it again.

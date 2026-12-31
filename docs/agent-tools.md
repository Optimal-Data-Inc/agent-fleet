# Tools for asking the owner things fast

For agents. When you need many quick answers (yes/no over 40 items, picking photos, ranking a list), open a small screen
on your page in the Fleet app instead of writing a long message. One or two questions still belong in chat.

1. `fleet tool list`. If a kept tool fits, use it: `fleet tool open swipe "Which of these recipe photos look good" < data.json`
2. If none fits, improve one (`fleet tool show NAME > NAME.html`) or write a new page, then
   `fleet tool open ./my-tool.html "why, in plain words" < data.json`. `tools/swipe.html` is a full example.
3. End your turn. The answer arrives as a message that starts with `[Fleet]`. Don't poll. A long answer is saved to a file it names.

The owner taps Keep on a tool worth reusing; until then it isn't in the list. Same name as a kept tool = a new version of it.

## Writing a page

One HTML file, script and styles inside it. It is for a phone first: big targets, one thing at a time, works in light and dark.

- `<meta name="description" content="…">` (required): what it is for, so the next agent finds it. Make the tool general; put
  this job's words in the data.
- `<meta name="fleet-data" content='…'>`: an example of the data it takes.
- `fleet.data`: what you piped in. `fleet.saved`: progress from last time, or null.
- `fleet.save(state)`: call on every change, so closing it loses nothing. Start from `fleet.saved`.
- `fleet.answer(value)`: sends the answer and closes the tool. Call it from a button, after showing what will be sent.
- Pictures: put `"image:/full/path.jpg"` anywhere in the data; it arrives as the picture itself. 25 MB in all.
- Colors: `var(--bg) --card --text --dim --line --yes --no --accent`.

It has no internet, no files, no Fleet key and can't open another page. Never ask for a password or key in one (`fleet sudo`,
`fleet secret ask`), and an answer is never the approval for money, migrations or anything that reaches customers.

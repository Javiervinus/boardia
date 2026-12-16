# Contributing

Thanks for your interest. This is a personal project, kept in spare time, so answers can take a while.

- **A bug or an idea:** open an issue first. Say what you did, what you expected and what happened. Use the
  sample board for screenshots, never your own data.
- **A security problem:** do not open an issue. See [SECURITY.md](SECURITY.md).
- **A small fix:** open a pull request directly.
- **Something bigger:** ask in an issue before you write it. This stays a board for one person: it has no teams,
  and it never makes an agent start working.

## Before you open a pull request

You need Node.js 26 or newer and pnpm. The [README](README.md#try-it) explains how to run it with a sample board.

```sh
pnpm install
pnpm check        # types and tests, the same as in GitHub
```

- Names in the code, comments and commits are in English. The texts people read are in Spanish and live in the
  `strings` folders.
- Commits follow [Conventional Commits](https://www.conventionalcommits.org).
- A change in behavior comes with its test. Test data is invented: no real names, addresses or keys.
- A new dependency needs a license compatible with MIT. No GPL or AGPL.

Issues and pull requests are welcome in English or Spanish. What you contribute is published under the
[MIT license](LICENSE).

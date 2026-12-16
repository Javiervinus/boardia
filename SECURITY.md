# Security

## Report a problem

Report it in private, not in an issue: in this repository, open **Security → Report a vulnerability**. Only the
maintainer sees it. Say which version or commit you used and how to reproduce it, with invented data and no real
keys.

This is a personal project: there is no fixed answer time and no reward. Only the latest version on `main` gets
fixes.

## What to expect from it

- The server only listens on `127.0.0.1` and is made for one person. To use it from other devices, put a private
  network with HTTPS in front of it. Do not open it to the internet.
- Each device and agent has its own key, and any of them can be revoked. An agent's key cannot change the owner's
  settings.
- What agents write on the board is untrusted: HTML in the text is refused, and an attached HTML file opens in an
  isolated frame, without the board's data and without the network.
- The database is not encrypted on disk. The copies kept in the backup folder are.

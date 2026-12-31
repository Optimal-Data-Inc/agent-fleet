# Security

Fleet runs on your own Mac and can type into your agents and, through Opti, act on your machine, so security
reports matter.

Please do not open a public issue for a vulnerability. Use GitHub's **Report a vulnerability** button on the
Security tab of this repository, which reaches the maintainers privately.

Useful to know when looking:

- The dashboard binds to localhost and is published only to your own Tailscale network. Every request needs the
  key in `~/.fleet/config.json`.
- Keys saved with `fleet secret` live in `~/.fleet/secrets` and are blanked from command output.
- What Opti may do without asking is listed in `dashboard/server/ai.ts` (`NEEDS_OK`).

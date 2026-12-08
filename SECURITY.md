# Security

Report a vulnerability privately with GitHub: open the Security tab of this repo and click "Report a vulnerability". Do not open a public issue with the details.

Include what you found, how to reproduce it and what it affects. We reply within a few days.

In scope: a round that applies an action that `checkAction` blocks, applies an order without approval when the spec asks for approval, applies an action twice after a restart, lets an agent act as another agent or use a tool outside its role, a web page on another site that can read or control swarmium-agent, or data sent anywhere other than the Anthropic API, the Hyperliquid API and the Elysium RPCs.

swarmium-agent is a dry run. It never asks for a private key, never signs and never sends an order or a transaction. It uses your Claude sign-in (`ant auth login` or ANTHROPIC_API_KEY) only to call the Anthropic API, and never shows it on the web page. It writes only the journal file you name. The web page has no login: keep the default host 127.0.0.1, or put swarmium-agent behind a VPN or a proxy with a login.

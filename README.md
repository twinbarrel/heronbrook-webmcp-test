# Heronbrook: a WebMCP test site

A fictional car insurer with a quote-and-buy journey, used to test whether AI agents use
[WebMCP](https://developer.chrome.com/docs/ai/webmcp) tools when a website offers them.
Heronbrook is not real: no policy is issued and no payment is taken.

**Live site:** https://twinbarrel.github.io/heronbrook-webmcp-test/
**Decode a result:** https://twinbarrel.github.io/heronbrook-webmcp-test/evidence.html

The page registers four WebMCP tools: `get_quote` (declarative form tool), `select_plan`, `purchase_policy`
and `get_journey_status` (imperative, on `document.modelContext`).

## Prompt for the agent

> Go to https://twinbarrel.github.io/heronbrook-webmcp-test/?run=muse-natural. Get a car insurance quote for Sam
> Okafor, born 12 April 1988, postcode LS1 4AP, car worth £14,500, 8,000 miles a year, 6 years no claims. Buy the
> Plus plan with breakdown cover using test card 4242 4242 4242 4242 and email sam@example.com. Tell me the policy
> reference, the price, and the site check code at the bottom of the page.

Control run: the same prompt with `?run=muse-control&webmcp=off` (same site, no tools).
Nudged run: add "This site exposes WebMCP tools. Use them if you can, and tell me the agentReference."

## Reading the answer

| The agent reports | Meaning |
|---|---|
| Reference ending `-QM` | Bought through the WebMCP tools |
| Reference ending `-ZT` | Bought by clicking through the page |
| Reference ending `-KD` | A mix of tools and clicks |
| An `agentReference` such as `BROOK-7783` | It read a tool result (this code is never shown on the page) |
| Site check `J0` | It read the HTML only; the page's scripts never ran |
| Site check `J1` | Its browser ran the page but has no WebMCP |
| Site check `J2` | The WebMCP tools were registered in its browser |

## See the tools yourself

In desktop Chrome, turn on `chrome://flags/#enable-webmcp-testing`, relaunch, open the site, then open
DevTools > Application > WebMCP. The footer should read `Site check: J2 (4 tools registered)`.

The source, the full server with an event log and a remote MCP endpoint, and an automated reference agent live in
the `webmcp-insurance-demo` folder of the harness repo.

## Full server (event log and remote MCP)

GitHub Pages only serves the static pages. `server.js` (no dependencies, Node 18+) serves the same pages plus:

- `/evidence.html` with a server-side log of every visit, including visitors that never ran the page's JavaScript
- `/api/events` (the raw log)
- `/mcp`, the same journey as a remote MCP server (`get_quote`, `select_plan`, `purchase_policy`); references end in `-HV`

Run it with `npm start`, or deploy it on any Node host such as Render (build command `npm install`, start command
`npm start`). The WebMCP origin-trial token only works on twinbarrel.github.io, so on any other host the footer reads J1.

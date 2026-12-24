# Site Improvement Suggestions: `kinetik.build` & `studio.kinetik.build`

Reviewed 2026-12-24 from the perspective of a developer seeing Kinetik for the first time. The review covered both live sites, their source, and the published npm packages installed in a clean project.

**Goal:** a developer should understand what Kinetik is for, get something running, and want to build with it.

**Summary:** the sites are light on examples and explanation, and a developer who follows them today gets stuck. Fix the broken path first, then the story, then add depth.

## 1. Fix what breaks for a new developer

### Blockers

- [x] **Published packages lag the docs.** The docs teach `listSessions`, `useCustomer`, `useCheckoutSessions` and `createMultiIdpAuth`, but none are in the npm releases (`0.2.1`). Publish a release, and test doc snippets against published packages.
- [x] **The homepage install command is incomplete.** It leaves out `@maetek/kinetik-adapter-memory`, which the Quickstart imports. (`INSTALL_CMD` in `apps/web/src/App.tsx`)
- [x] **The Quickstart does nothing on Node.** `export default { port, fetch }` starts no listener there, so the process exits silently. The example also has no product, quote or checkout. Use the [Developer's Guide quickstart](./DEVELOPERS_GUIDE.md#2-5-minute-quickstart) and add `@hono/node-server`; that combination completed a $25 checkout on the published packages. (`apps/web/src/data/docs.ts`)
- [x] **Studio cannot publish to a Quickstart server.** Studio defaults to `localhost:4000`, but that server answers the browser's CORS preflight with `401`. Add a documented CORS option to `@maetek/kinetik-server`. The MetroRide example has its own CORS handling, enabled through `CORS_ORIGINS`.
- [x] **The Studio simulator dead-ends.** After payment it stops at "Finding a nearby driver", where the only action is Cancel, because the simulated user is always a customer. Add an "Act as: Customer / Driver / System" switch. (`apps/studio-app/src/components/MobileSimulator.tsx`)
- [x] **Editing a product breaks the simulator.** Adding a required field makes it fail with "Invalid inputs", because its inputs are hard-coded. Build them from the product's `inputSchema`, and show which field failed.
- [x] **Studio loses all work on refresh.** Save to local storage, and add JSON import and share links.

### Smaller fixes

- [x] The status banner in the homepage's adaptive preview is white text on white in dark mode.
- [x] `docs.kinetik.build` opens the marketing overview instead of the docs.
- [x] The `$schema` URL written by `kinetik init` (`https://kinetik.build/schemas/kinetik.config.v1.json`) returns the site's HTML, not a JSON Schema.
- [x] The GitHub repository description still says `@kinetix/*`.

## 2. `kinetik.build`: explain why it exists

The homepage goes from "Commerce in Motion" straight to 11 package names and brand hex codes. It never says what problem Kinetik solves.

- [ ] **Lead with the problem.** Suggested copy:

  > Checkout for things that aren't just a cart. Rides, rentals, bookings and deliveries have prices that change, payments held before work starts, and a final charge that differs from the quote. Kinetik handles that as rules and workflows you define.

- [ ] **Follow one ride through the system:** quote → payment hold → driver matched → trip runs long → final charge. Show the JSON behind each step.
- [ ] **Demonstrate payment safety.** This is Kinetik's strongest feature, and today it is one dense docs entry. Show a timeout during capture, a retry, and a single charge.
- [ ] **Add "When to use Kinetik, and when not to".** Compare it with Stripe alone, Medusa, and a hand-built state machine.
- [ ] **Move packages, tokens and brand sub-marks down the page.** Group packages as "start here", "production" and "UI".
- [ ] **Show the code in the Playground.** Put editable rules beside the receipt and explain why each rule fired.

## 3. Docs: teach, then reference

The docs are 14 cards on a single page, with no links to individual topics. The [Developer's Guide](./DEVELOPERS_GUIDE.md) is much more complete, but the site does not link to it.

- [ ] **Give each topic its own URL,** generated from the Developer's Guide so there is one source of truth.
- [ ] **Add the basics:** syntax highlighting, copy buttons, and `llms.txt` for coding agents.
- [ ] **Restructure as** Quickstart → Concepts → Tutorials → Recipes → API reference.
- [ ] **Write recipes around real tasks:**
  - Surge pricing
  - Deposits and payment holds
  - Cancellation fees
  - 3-D Secure
  - Limited stock
  - Adding Kinetik to a Next.js app
- [ ] **Move the VPS rollback steps out of the public docs.** They describe this project's own hosting and already live in [`deploy/README.md`](../deploy/README.md).

## 4. Studio: make it the best demo

Studio opens on a ride-share form with no introduction, and everything in it is MetroRide.

- [ ] **Start with a template picker:** ride-share, coworking pass, equipment rental, and retail with stock. Include a 60-second tour.
- [ ] **Make rules editable.** Today rules can only be toggled, plus one field for the surge factor, so nobody can build their own pricing.
- [ ] **Make the workflow graph readable.** Transition labels are cut off and overlap. Clicking a state should show its transitions, actors, guards and effects.
- [ ] **Replace "Export JSON" with "Use this in my app":** config files plus a runnable server snippet.
- [ ] **Link both ways:** "Open in Studio" on docs examples, and "Learn more" in each Studio panel.

## Suggested order

| Step | Focus | Work |
| --- | --- | --- |
| 1 | **Unblock** | npm release, Quickstart, CORS, simulator, saved work, smaller fixes |
| 2 | **Explain** | New homepage story, and real docs pages generated from the guide |
| 3 | **Prove** | A second full example, such as equipment rental or coworking |
| 4 | **Deepen** | Studio templates, rule editor and code export |

Step 1 comes first because better marketing would only send more people into a broken Quickstart. Step 3 matters because with MetroRide as the only example, Kinetik looks like a ride-share kit; it also covers the open 7.5 milestone in [`PROJECT_PLAN.md`](./PROJECT_PLAN.md).

## How to tell it worked

- A developer can copy the homepage Quickstart into an empty Node project and complete a checkout without other help.
- Every code sample on the site runs against the published npm packages, checked in CI.
- The default Studio project can be simulated from quote to final charge.
- A product, its rules and its workflow can be changed in Studio, survive a refresh, and be published to a local server.

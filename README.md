# companion-module-analogway-aquilon

[Bitfocus Companion](https://bitfocus.io/companion) module for **Analog Way Aquilon** (RS / C series), firmware **v4.0 or higher**,
using the REST API (`http://<ip>/api/tpp/v1`) described in the _Aquilon REST API Programmer's Guide_ (v6.0 of the document).

User documentation: [companion/HELP.md](./companion/HELP.md)

## Design

- **REST is stateless (no push).** Writes are plain `POST`s. Live state is polled, but only for values that a feedback on a button
  actually uses (`src/poller.ts`), plus `GET /system` as heartbeat (its round-trip time is the `latency_ms` variable).
  With the option _Poll all inputs_ every enabled input is watched by an internal owner (`__input:N`) to feed the signal status variables and the _Any input has a problem_ feedback. Three failed polls in a row trigger a reconnect with back-off.
- **AWJ (optional, `src/awj.ts`, `src/awjstore.ts`).** The second interface of the device (JSON over TCP port 10606, messages end with `0x04`,
  guide v6.2) gives what REST lacks: last loaded memories, T-bar, layer freeze, keying and backups. `AwjStore` subscribes the
  watched property paths (push) and verifies them by reading every 5 s; three silent rounds count as a dead connection.
  REST stays the base (discovery, writes, standard status); losing AWJ never affects it.
- **Thumbnails** (`src/thumbnails.ts`): `/api/device/snapshots/<kind>/<n>` as PNG for the _Thumbnail picture_ feedback, one shared queue with at
  least 1.1 s between requests (the device allows one per second).
- **Discovery** (`src/state.ts`) reads screens, auxiliary screens, inputs, images and multiviewers once after connecting, in batches
  that stop at the first batch without a single valid answer. Names feed the dropdowns, variables and presets.
- **Authentication**: `POST /auth/login?identifier=Admin&password=…` → `auth-jwt` cookie. An expired cookie is renewed
  transparently; parallel requests share one login.
- `src/actions.ts`, `src/feedbacks.ts`, `src/variables.ts`, `src/presets.ts` use the typed schema of `@companion-module/base` 2.x.
- Source selection (`input` + number, …) is shared between actions and feedbacks in `src/sources.ts`.

Neither the REST API (guide v6.0) nor the AWJ protocol (guide v6.2) offers GPIO, setting freeze, cut, take time, T-bar control or test patterns,
so the module has no actions for them. **Timer start/stop/pause** are not in the guides either; they use the path of the Web RCS object model
(`DeviceObject/$timer/@items/TIMER_n/control/@props/xStart|xStop|xPause`, state in `.../status/@props/state`) as shown by the community
module `companion-module-analogway-awj`, sent over the AWJ connection. Treat that as unverified until tested on a device.

## Development

```bash
yarn            # install
yarn build      # compile to dist/
yarn dev        # compile in watch mode
yarn lint
yarn test       # build + run the tests
yarn package    # build the installable .tgz
```

The tests (`test/`) start a fake Aquilon (`test/mock-aquilon.mjs`) that implements the endpoints of the guide and exercise the HTTP
client, login/renewal, discovery, every action's request, feedbacks including polling, presets, variables and connection loss.

**Not yet verified against real hardware.** The mock is derived from the guide, so any place where the real firmware deviates from
the document is invisible to the tests. Known inconsistencies of the guide are handled defensively: `IsEnabled`/`isEnabled`,
`auxiliary-screen` vs. `auxiliary-screens` in examples (the endpoint definition is used), `auxiliaryScreenIds ` with a stray space in one example.

## License

MIT

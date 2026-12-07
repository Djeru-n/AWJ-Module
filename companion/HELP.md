## Analog Way Aquilon

Controls **Aquilon RS and C series** presentation systems (RS alpha, RS1–RS6, C, C+, CMINI, CMAX) through the REST API
of firmware **v4.0 or higher**. Older firmware is not supported.

### Configuration

| Field                  | Description                                                                                                                                                 |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| IP address / port      | Address of the Aquilon (HTTP, port 80 by default)                                                                                                           |
| Admin password         | Only needed if the Web RCS is password protected. The user name is always `Admin`.                                                                          |
| Feedback poll interval | How often values used by feedbacks are re-read (default 1000 ms). The REST API cannot push changes, so feedbacks are polled.                                |
| Poll all inputs        | Keeps the input status variables and counters up to date (one request per enabled input and poll interval, default on)                                      |
| Use the AWJ connection | Opens a second connection (TCP port 10606) for status the REST API cannot give: loaded memories, T-bar, frozen layers, with push notifications. Default on. |
| AWJ TCP port           | Default 10606. The port must be enabled in the Web RCS security settings (up to 5 clients can connect).                                                     |
| Thumbnail refresh      | Refresh time of picture feedbacks in seconds (default 2). The device allows one snapshot request per second in total.                                       |
| Rescan labels every    | Re-reads screen, input and image names for dropdowns, variables and presets (default 10 min, 0 = never)                                                     |
| MAC address            | Only for Wake-on-LAN. Web RCS → Device Overview → Network, or front panel CONTROL → Network.                                                                |

After connecting, the module reads which screens, auxiliary screens, inputs, still images and multiviewers exist, so dropdowns
show their names. Use the action **Refresh device information** after renaming something on the device.

### Actions

- **Take** – takes one or several screens and auxiliary screens at the same time
- **Recall screen / auxiliary screen / master / multiviewer memory** – to Preview or Program
- **Set screen layer source**, **Set auxiliary screen layer source** – input, still image, screen, color or none
- **Set screen background set** – background set 1–8 or none
- **Set multiviewer widget source** – input, image, screen program/preview, auxiliary screen, timer or none
- **Audio: mute / unmute / toggle** – one channel or all channels (channel `0`) of an input, output, multiviewer, Dante Rx or Dante Tx
- **Audio: set channel source** – outputs, multiviewers and Dante Tx
- **Screen layer: select keying preset / keying on, off, toggle** (AWJ)
- **Input, background set and group backup: switch manually / automatic mode** (AWJ)
- **System: reboot / shut down / Wake-on-LAN**
- **Timer: start / stop / pause / toggle** (AWJ, see the note below)
- **Custom AWJ command** – any `get` or `replace` of the AWJ protocol
- **Custom REST request** – any request below `/api/tpp/v1`

Number fields and dropdowns accept expressions and variables, e.g. a memory number taken from a custom variable.

### Feedbacks

**Boolean (button style)**

- Device connected · Device is linked
- Screen layer source · Screen layer status · Screen background set · Auxiliary screen layer source
- Screen enabled · Auxiliary screen enabled · Multiviewer enabled
- Multiviewer widget enabled · Multiviewer widget source
- Background set state (valid / empty)
- Input signal valid · Input frozen · **Any input has a problem** (no signal and/or frozen, needs _Poll all inputs_)
- Audio muted · Audio level detected
- **AWJ connection**: AWJ connection established · Screen memory loaded · Auxiliary screen memory loaded · Master memory loaded · Screen layer frozen · **Timer state** (running / paused / stopped / elapsed)

**Value (text, for button text and expressions)**

- Screen layer source (text) · Screen layer status (text) · Screen background (text)
- Auxiliary screen layer source (text) · Multiviewer widget source (text)
- Input status (text): `OK`, `No signal`, `Frozen`, `Disabled`
- Audio state (text): `Muted`, `Unmuted`, `Mixed`, each with `+ level` while a signal is detected
- **AWJ connection**: Screen / Auxiliary screen / Master loaded memory (text) · Timer state (text) · Timer time (text, experimental)

**Picture (advanced)**

- **Thumbnail picture** – live snapshot of an input, still image, output, multiviewer or timer on the button
  (that is how timers can be _seen_; their state cannot be read). At most one snapshot per second is loaded in total, so with many
  thumbnails each one refreshes more slowly.

A feedback starts polling its value when it is used on a button; unused values cost nothing.

### Variables

- `connected`, `system_type`, `system_label`, `system_version`, `system_linked`, `system_link_name`
- `latency_ms` – response time of the device (rounded to 10 ms)
- With the AWJ connection: `awj_connected`, `screen_N_program_memory`, `screen_N_preview_memory`, `aux_N_program_memory`,
  `aux_N_preview_memory`, `master_program_memory`, `master_preview_memory` (the memory that was loaded last, empty if unknown), `timer_N_state` (Stopped / Running / Paused / Elapsed), `timer_N_label` (name of the timer), `timer_N_time` and `timer_N_ms` (current time of the timer, **experimental**)
- Labels: `screen_N_label`, `aux_N_label`, `input_N_label`, `image_N_label`, `multiviewer_N_label` for everything that is enabled on the device
- With _Poll all inputs_: `input_N_valid`, `input_N_frozen`, `input_N_status` (`OK` / `No signal` / `Frozen`) for every enabled input,
  and the counters `inputs_total`, `inputs_valid`, `inputs_invalid`, `inputs_frozen`

### Presets

Take buttons for every enabled screen, memory recall buttons, input signal indicators (green = signal, red = no signal, blue = frozen),
audio mute toggles, a device-online indicator, Wake-on-LAN, a **Status** section
(layer source text, loaded memories, input alarm, Dante Tx audio state, device linked, AWJ connection) and a **Pictures** section
(thumbnails of inputs, images, multiviewers and timers). With the AWJ connection there is also a **Timers** section with start/pause and stop buttons for each timer. The text of the status buttons comes from value feedbacks
through button-local variables (`$(local:source)`). Presets are rebuilt after each scan, so they carry the current names.

### What neither interface offers

These functions are **not part of the documented REST API or AWJ protocol** (guides v6.0 / v6.2) and are therefore not available:
GPIO, setting freeze, cut, take time, T-bar and test patterns. Frozen state of inputs and layers can only be _read_.
For anything not listed above, the **Custom REST request** and **Custom AWJ command** actions can call endpoints that a later firmware may add.

**Timers are different:** start, stop and pause are not in the guides either, but the Web RCS uses them and the community module for the older
interface (`companion-module-analogway-awj`) shows the object path. This module sends the same commands through the AWJ connection
(`DeviceObject/$timer/@items/TIMER_n/control/@props/xStart`, `xStop`, `xPause`). That is **not officially documented**, so check it on your device
and tell the maintainer if a firmware does not react. Setting the timer duration is not implemented.

**Timer time (experimental):** the module reads the current time of each timer (`status/@props/value`, in milliseconds) through the AWJ connection
and shows it as `mm:ss` in `timer_N_time`; the timer presets display it. It is the cheaper alternative to the thumbnail, because the
value is pushed by the device and does not need snapshots. The community module for the older interface says that only the LivePremier
(firmware 4.3 and higher) reports this value and other devices do not, so on the Aquilon the field may stay **empty**. Check with the
**Custom AWJ command** action: `get` on `DeviceObject/$timer/@items/TIMER_1/status/@props/value`. Whether the value is the remaining or the elapsed time depends on the timer type. Names given to the timers on the device appear in the dropdowns ("Timer 1 – Opening"), on the preset buttons and in `timer_N_label`; they are read when the AWJ connection comes up and picked up again when they change.

### About the AWJ connection

AWJ is optional. Without it everything else works through REST; the module logs one warning and keeps retrying in the background.
The guide does not describe a login for the TCP port, so if your device is password protected and the connection does not come up,
check the Web RCS security settings. Changes are subscribed, so they arrive immediately; additionally every watched value is read again every 5 seconds.

### Troubleshooting

- _Authentication failure_: set the Admin password, or check it in the Web RCS.
- _No dropdown entries / "(disabled)"_: the screen or input is disabled on the device.
- Errors of failed actions (for example a memory that does not exist) are written to the connection's log.

# Reconnecting channels after a network outage

Research snapshot: November 30, 2026. Raphie code is read at commit `1f7ef171`, with the installed dependencies: `@slack/socket-mode` 2.0.7, `@slack/web-api` 7.19.0, `p-retry` 4.6.2, `retry` 0.13.1, `@chat-adapter/slack` and `@chat-adapter/discord` 4.45.0, `discord.js` 14.28.0 with `@discordjs/ws` 1.2.3, and Bun 1.4.4 (the repo pins 1.4.5).

Claims are marked **[read]** when they come from source, docs or a man page, **[ran]** when they were tried locally, **[inferred]** when they are reasoning from those, and **[unverified]** when they could not be checked. Two things were run locally: loopback-only experiments, and a 10-second `route -n monitor` sample. No model calls and no calls to Slack, Discord or Telegram were made.

## What Raphie did

Raphie took the per-channel route with no SDK internals and no network probing. Only Slack needed a change: its bridge now runs its own `SocketModeClient` with public options (auto-reconnect off, one try per attempt, a 10-second request timeout), retries at 1 second doubling to 30, and hands events to the Chat SDK adapter through its documented forwarded-event path. Discord and Telegram already recovered on their own and were left as they were. Network-change and wake detection (recommendation 2 below) were not built.

## Summary

**The incident is mostly a retry-policy bug, not a missing network signal.** Slack's client does not stop after one connection error. The `WebClient` inside `SocketModeClient` retries `apps.connections.open` up to 100 times, waiting `1.3^n` seconds between attempts with no cap. So the wait grows with the outage:

| Outage length | Wait before the next attempt |
| ------------- | ---------------------------- |
| 1 minute      | up to 18 s                   |
| 5 minutes     | up to 87 s                   |
| 30 minutes    | up to 7 minutes              |
| 1 hour        | up to 15 minutes             |
| 6 hours       | up to 1.6 hours              |

Requests also have no timeout by default (`timeout = 0`), so a single hung connect can stall the loop for good. Socket Mode's "unrecoverable `RequestError`" path is reached only after all 100 retries, which takes about 8×10¹¹ s. If it were reached, Bun 1.4.4 would exit the process on the resulting unhandled rejection. It would not hang. ([details in §6](#6-slack-socket-mode-confirmed-and-upstream))

**Recommendation, ranked:**

1. **Own the retry loop in Raphie, for every channel. Most value, all platforms, no new dependencies.** Each channel supervisor reconnects with gRPC-style capped, jittered backoff: 1 s, ×1.6, ±20 %, capped at about 30 s. It uses its own abortable sleep, and it reports connected or disconnected state truthfully.
   - **Slack:** subclass the adapter's protected `startSocketMode`. Create the `SocketModeClient` with `autoReconnectEnabled: false`, a short `WebClient` `retryConfig`, and a request `timeout`. Then Raphie sees every `disconnected` event and does the retrying itself. Upgrading to `@slack/socket-mode` 3.2.0 does not fix this: it has the same retry policy and the same unrecoverable-`RequestError` rule.
   - **Telegram:** already close. Add jitter, and let a network nudge cut the current sleep and abort the in-flight long poll.
   - **Discord:** already retries forever. Its `@discordjs/ws` shard loop waits a flat 500 ms with no backoff. That is the "probe every couple of seconds" pattern the owner wants to avoid, but it lives inside discord.js.
2. **"Network may have changed" nudges from local signals only, with no remote probing. Cheap, all platforms, pure TypeScript.**
   - A timer-drift wake detector: a `setInterval` that notices it fired much later than scheduled, which means the machine slept.
   - A diff of `os.networkInterfaces()` every 5–10 s. This is a local `getifaddrs` call with no packets sent.
   - On a nudge, each supervisor resets its backoff and tries once, right away. This is the pattern gRPC-Android and Chromium's GCM client use.
   - Together these cover laptop sleep and wake, Wi-Fi switches, VPNs, and cable or interface changes. They do not cover an upstream outage while the link stays up, such as the DNS incident; the capped backoff in point 1 handles that within about 30 s.
3. **Optional per-OS event sources, to replace or speed up the interface diff:**
   - macOS: spawn `route -n monitor` and keep only `RTM_NEWADDR`, `RTM_DELADDR`, `RTM_IFINFO`, `RTM_ADD`, `RTM_DELETE` and `RTM_CHANGE` lines.
   - Linux: spawn `ip monitor link address route` when iproute2 is installed.
   - Windows: `NotifyIpInterfaceChange` and related calls through `bun:ffi`.

   Each adds a parser for output that is not a stable API, a child process, or experimental FFI. They save at most one diff interval (≤ 10 s), so they are worth doing later, not first. Do not use NWPathMonitor or SCDynamicStore from Bun: both need C blocks or a run loop, and `bun:ffi` is marked experimental.

4. **Desktop nudge: skip for now.** The desktop app is a client of the web host and may run on a different machine from the runtime. Its network is not the runtime's network, and headless servers have no desktop at all. If it is ever wanted, use `system-configuration` (SCDynamicStore) or `if-watch` in Rust and POST a nudge to an authenticated endpoint. It is only useful when both run on the same Mac.

**Servers and desktops.** The same design works on both. On a server, interfaces rarely change, so recovery from an outage relies on the capped backoff (≤ 30 s after the network returns) plus the protocol heartbeats the services already send. That traffic goes to Slack, Discord and Telegram themselves and adds no probes. Inside Docker, the container sees only its own veth interface, so the interface diff detects almost nothing there, and the capped backoff carries the load. On a laptop, the wake detector and the interface diff make recovery near-immediate.

**What "almost immediately" can mean without probing [inferred].**

- After a local change (wake, Wi-Fi, VPN): within one nudge interval plus one connect, about 1–10 s.
- After an upstream-only outage: within the backoff cap. You cannot learn that a remote host is reachable again without contacting it. A reconnect attempt is that contact, and with a 30 s cap it costs one DNS lookup plus one TCP/TLS handshake per channel every 30 s during an outage.

## 1. OS network-change notifications

### Bun and Node

- Node's `os` module has no network events, only the `os.networkInterfaces()` snapshot. [read] [Node os docs](https://nodejs.org/api/os.html)
- The closest Node request found was for default-gateway discovery, and it was closed. [read] [nodejs/node#5417](https://github.com/nodejs/node/issues/5417)
- Bun documents TCP/TLS and UDP sockets, with no raw or netlink sockets and no network-change event. [read] [Bun TCP](https://bun.sh/docs/api/tcp)
- `bun:ffi` is described as "**experimental**, with known bugs and limitations. Do not rely on it in production". [read] [Bun FFI](https://bun.sh/docs/api/ffi)
- A `JSCallback` created with `threadsafe: true` can be called from any thread, and must be treated as returning `void` on the C side. [read] [Bun FFI](https://bun.sh/docs/api/ffi)
- The FFI docs say nothing about C blocks. [read] [Bun FFI](https://bun.sh/docs/api/ffi)

**npm.** No maintained package emits network-change events.

- `network-change`, `node-network-change` and `macos-network-monitor` do not exist on npm. [read] (`npm view`)
- `default-gateway` and `network-default-gateway` do a one-shot gateway lookup by spawning `ip` or `netstat`/`route`. [read] [default-gateway source](https://github.com/silverwind/default-gateway/blob/master/index.js), [network-default-gateway source](https://github.com/lucafornerone/network-default-gateway/tree/main/src/platforms)
- `is-online` probes remote hosts, which is exactly what the owner wants to avoid. [read] [is-online source](https://github.com/sindresorhus/is-online/blob/main/index.js)
- `node-netlink` 0.0.6 exists, with 2 stars, and was not evaluated further. [read, metadata only]

### macOS

- **PF_ROUTE routing socket.** `route monitor` will "continuously report any changes to the routing information base, routing lookup misses, or suspected network partitionings". [read] (local `man 8 route`; [Apple's copy](https://developer.apple.com/library/archive/documentation/System/Conceptual/ManPages_iPhoneOS/man8/route.8.html), not fetched)
  - The SDK's `net/route.h` defines `RTM_ADD`, `RTM_DELETE`, `RTM_CHANGE`, `RTM_NEWADDR` ("address being added to iface"), `RTM_DELADDR`, `RTM_IFINFO` ("iface going up/down etc."), `RTM_IFINFO2` and others. [read] (local SDK header)
  - **[ran]** `route -n monitor` runs without root. A 10-second sample on this Mac produced 6 messages, all `RTM_MISS`, which are lookup misses and not changes. Each message is multi-line and starts with `got message of size N on <date>`. Any consumer must filter by type, and the text format is not a stable API. [inferred]
  - From Bun: `Bun.spawn(["route", "-n", "monitor"])`, then read stdout, match the `RTM_*` type lines, and debounce. [inferred]
  - This is the same kernel mechanism the Rust `netwatcher` crate uses through a raw `AF_ROUTE` socket. [read] [netwatcher watch_route.rs](https://github.com/thombles/netwatcher/blob/HEAD/src/watch_route.rs)
- **SystemConfiguration.**
  - `SCNetworkReachability` is `API_DEPRECATED_WITH_REPLACEMENT(... "Use NWPathMonitor" ...)` as of macOS 14.4. [read] (SDK header `SCNetworkReachability.h`; [Apple docs](https://developer.apple.com/documentation/systemconfiguration/scnetworkreachability))
  - `SCDynamicStore` is not deprecated. A client sets notification keys or patterns such as `State:/Network/Global/IPv4` and gets a callback on a run loop or on a dispatch queue (`SCDynamicStoreSetDispatchQueue`, macOS 10.6+). [read] [SCDynamicStoreSetNotificationKeys](<https://developer.apple.com/documentation/systemconfiguration/scdynamicstoresetnotificationkeys(_:_:_:)>), [SCDynamicStoreSetDispatchQueue](<https://developer.apple.com/documentation/systemconfiguration/scdynamicstoresetdispatchqueue(_:_:)>)
  - From Bun this would need FFI to CoreFoundation types plus a thread-safe callback. That is possible but fragile. [inferred]
- **Network.framework.** `NWPathMonitor` (macOS 10.14+) is "an observer that you use to monitor and react to network changes". [read] [NWPathMonitor](https://developer.apple.com/documentation/network/nwpathmonitor)
  - The C API is `nw_path_monitor_create`, then `nw_path_monitor_set_update_handler`, which takes a **block**, then `nw_path_monitor_set_queue`, then `nw_path_monitor_start`. [read] [nw_path_monitor_set_update_handler](<https://developer.apple.com/documentation/network/nw_path_monitor_set_update_handler(_:_:)>)
  - A Bun `JSCallback` is a plain function pointer, not a block. Using it would mean hand-building a block literal or shipping a helper dylib. [inferred]
- **Entitlements.** `com.apple.security.network.client` applies to sandboxed apps only. [read] [Apple entitlement docs](https://developer.apple.com/documentation/bundleresources/entitlements/com.apple.security.network.client)
  - None of the pages read names an entitlement for path monitoring, SCDynamicStore reads or routing sockets. A plain CLI or launchd agent should need none. [inferred; unverified on a real launchd agent]

### Linux

- **rtnetlink.** Open `socket(AF_NETLINK, SOCK_RAW, NETLINK_ROUTE)` and bind with an `nl_groups` bitmask such as `RTMGRP_LINK | RTMGRP_IPV4_IFADDR`. The default of 0 receives no multicasts. [read] [netlink(7)](https://man7.org/linux/man-pages/man7/netlink.7.html), [rtnetlink(7)](https://man7.org/linux/man-pages/man7/rtnetlink.7.html)
  - "NETLINK_ROUTE … groups allow other users to receive messages", so listening needs no capability. [read] [netlink(7)](https://man7.org/linux/man-pages/man7/netlink.7.html)
  - `RTMGRP_IPV4_ROUTE` and `RTMGRP_IPV6_*` come from `<linux/rtnetlink.h>`. They are not on the man page. [inferred]
- **`ip monitor`** (iproute2) streams link, address, route and other events. [read] [ip-monitor(8)](https://man7.org/linux/man-pages/man8/ip-monitor.8.html)
  - From Bun, spawn `ip monitor link address route` when `ip` is on the path. Netlink directly would need `bun:ffi` to libc `socket`, `bind` and `recv` on a Worker. [inferred]
- **NetworkManager** exposes a `StateChanged` signal and `State` and `Connectivity` properties over D-Bus. Its connectivity check fetches `ConnectivityCheckUri`, so NetworkManager itself does probe a remote host. [read] [NetworkManager D-Bus API](https://networkmanager.dev/docs/api/latest/gdbus-org.freedesktop.NetworkManager.html)
- **systemd-networkd** exposes `OperationalState`, `OnlineState`, `AddressState` and related properties on `org.freedesktop.network1`. [read] [org.freedesktop.network1](https://www.freedesktop.org/software/systemd/man/latest/org.freedesktop.network1.html)
  - Changes probably arrive as `PropertiesChanged` signals. [inferred]
  - Both D-Bus routes need a D-Bus client or a spawned `busctl monitor`/`gdbus monitor`, and many servers run neither daemon. [inferred]
- **Docker** [inferred, not tested]:
  - A container in its own network namespace sees only its veth or `eth0`.
  - Host Wi-Fi changes and upstream or DNS outages produce no events inside it.
  - Slim images often lack iproute2 and D-Bus.

### Windows

All four calls are in `Iphlpapi.dll`. [read]

| Call                           | Covers              | Behaviour                                                                                      | Source                                                                                                        |
| ------------------------------ | ------------------- | ---------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| `NotifyIpInterfaceChange`      | Interface changes   | Callback on an OS thread; cancel with `CancelMibChangeNotify2`, never from inside the callback | [docs](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-notifyipinterfacechange)      |
| `NotifyUnicastIpAddressChange` | Address changes     | Same callback and cancel pattern                                                               | [docs](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-notifyunicastipaddresschange) |
| `NotifyRouteChange2`           | Route changes       | Same callback and cancel pattern                                                               | [docs](https://learn.microsoft.com/en-us/windows/win32/api/netioapi/nf-netioapi-notifyroutechange2)           |
| `NotifyAddrChange`             | IPv4 addresses only | Older one-shot call; must be re-armed after each notification                                  | [docs](https://learn.microsoft.com/en-us/windows/win32/api/iphlpapi/nf-iphlpapi-notifyaddrchange)             |

These take plain function pointers, so `bun:ffi` with `JSCallback({ threadsafe: true })` could call them. [inferred; not tested on Windows]

### What Chromium uses (for comparison)

| OS      | Mechanism                                                                                                                                                                                  | Source                                                                                                                                                                                                                                                                                                                                       |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| macOS   | `SCNetworkReachability` plus SCDynamicStore keys `State:/Network/Global/{Interface,IPv4,IPv6}`. An NWPathMonitor path exists behind a feature flag that is off by default on macOS builds. | [network_change_notifier_apple.mm](https://github.com/chromium/chromium/blob/main/net/base/network_change_notifier_apple.mm), [network_config_watcher_apple.cc](https://github.com/chromium/chromium/blob/main/net/base/network_config_watcher_apple.cc), [features.cc](https://github.com/chromium/chromium/blob/main/net/base/features.cc) |
| Linux   | A netlink socket subscribed to `RTMGRP_IPV4_IFADDR`, `RTMGRP_IPV6_IFADDR`, `RTMGRP_NOTIFY` and `RTMGRP_LINK`                                                                               | [address_tracker_linux.cc](https://github.com/chromium/chromium/blob/main/net/base/address_tracker_linux.cc)                                                                                                                                                                                                                                 |
| Windows | Overlapped `NotifyAddrChange`                                                                                                                                                              | [network_change_notifier_win.cc](https://github.com/chromium/chromium/blob/main/net/base/network_change_notifier_win.cc)                                                                                                                                                                                                                     |

All read from `main`; links are not pinned.

## 2. Cheap local signals

- **Diffing `os.networkInterfaces()`.** This calls `getifaddrs` locally and sends no packets. [inferred from the [Node os docs](https://nodejs.org/api/os.html), which describe it as listing "network interfaces that have been assigned a network address"]
  - It catches interfaces appearing or disappearing, address changes (DHCP renew, a new Wi-Fi network, a VPN coming up or down) and IPv6 renumbering.
  - It misses an upstream outage while the link stays up, DNS returning wrong answers (the incident), captive portals, and route-only changes on an unchanged address.
  - It misses changes on the host when running inside a container.
  - Compare a stable digest: the names and addresses of non-internal interfaces, sorted. Running it every 5–10 s is negligible work. [inferred]
  - On this Mac it lists 14 interfaces, including `utun*`, `awdl0`, `llw0` and `bridge*`. AWDL and low-latency WLAN interfaces may change on their own, so exclude them or accept rare harmless nudges. [ran / inferred]
- **Detecting sleep and wake through timer drift.** Keep a `setInterval(check, 5000)` that records `Date.now()`. A gap much larger than 5 s (say over 15 s) means the process was suspended, so nudge every channel. [inferred]
  - Electron offers the same signal as `powerMonitor` `suspend` and `resume` events, but Raphie's runtime is not Electron. [read] [Electron powerMonitor](https://www.electronjs.org/docs/latest/api/power-monitor)
- **Dead-connection detection through protocol heartbeats.** These send traffic only to the service already in use:
  - Slack's client pings every 5 s. It terminates the socket when no pong arrives within `clientPingTimeout` (5 s), or no server ping arrives within `serverPingTimeout` (30 s). [read] (`node_modules/@slack/socket-mode/dist/src/SlackWebSocket.js:47`, `:183-215`)
  - Discord closes a "Zombie connection" when a heartbeat was not acked by the next beat, about 41 s at Discord's usual interval. [read] [WebSocketShard.ts L501-L504](https://github.com/discordjs/discord.js/blob/%40discordjs/ws%401.2.3/packages/ws/src/ws/WebSocketShard.ts#L501-L504)
  - Telegram's long poll uses a client timeout of `pollSeconds + 15` = 45 s. [read] (`packages/runtime/src/infrastructure/telegram/api.ts:127-142`)
  - TCP keepalive adds nothing here. Its OS defaults are around 2 hours, and these protocols already heartbeat. [inferred]
- **`navigator.onLine` and `net.isOnline()`.** These are local "has a network" flags, not reachability.
  - MDN: a "connection to LAN is considered online, even though the LAN may not have Internet access … this property is inherently unreliable". [read] [MDN navigator.onLine](https://developer.mozilla.org/en-US/docs/Web/API/Navigator/onLine)
  - Electron: `false` "is a pretty strong indicator" but `true` "is inconclusive". [read] [Electron net](https://www.electronjs.org/docs/latest/api/net)
  - So the same holds for any local signal: use it to _trigger_ a reconnect attempt, never to _skip_ one.

## 3. How established clients reconnect

| Client                                    | Retries forever?                                               | Delay between attempts                                                   | Notes                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------- | -------------------------------------------------------------- | ------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `@slack/socket-mode` 2.0.7 (Raphie today) | Effectively (100 WebClient retries)                            | `1.3^n` s, no cap or jitter; plus 5 s × failures between socket attempts | See §6                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| python-slack-sdk 3.48.0, builtin client   | Yes, after the first connect succeeds                          | Fixed `ping_interval` (5 s)                                              | Monitor thread reconnects when the session is inactive or the ping/pong is stale for more than 4 × 5 s. A failure on the very first connect is raised to the caller. [read] [builtin/client.py L254-L293](https://github.com/slackapi/python-slack-sdk/blob/v3.48.0/slack_sdk/socket_mode/builtin/client.py#L254-L293), [connection.py L247-L299](https://github.com/slackapi/python-slack-sdk/blob/v3.48.0/slack_sdk/socket_mode/builtin/connection.py#L247-L299) |
| python-slack-sdk 3.48.0, aiohttp client   | Yes, including the first connect                               | Fixed `ping_interval`                                                    | `while not self.closed` loop. [read] [aiohttp/\_\_init\_\_.py L347-L417](https://github.com/slackapi/python-slack-sdk/blob/v3.48.0/slack_sdk/socket_mode/aiohttp/__init__.py#L347-L417)                                                                                                                                                                                                                                                                            |
| python-slack-sdk, `apps.connections.open` | Only on `ratelimited`; other API errors are re-raised          | —                                                                        | The loops above catch and retry those. [read] [client.py L46-L61](https://github.com/slackapi/python-slack-sdk/blob/v3.48.0/slack_sdk/socket_mode/client.py#L46-L61)                                                                                                                                                                                                                                                                                               |
| `@discordjs/ws` 1.2.3 (discord.js 14.28)  | Yes                                                            | Flat 500 ms, no backoff                                                  | The source comment calls out "no internet connection … very fast and draining reconnection loop". [read] [WebSocketShard.ts L304-L311](https://github.com/discordjs/discord.js/blob/%40discordjs/ws%401.2.3/packages/ws/src/ws/WebSocketShard.ts#L304-L311)                                                                                                                                                                                                        |
| grammY 1.48 `bot.start()`                 | Yes; 401 and 409 stop it                                       | Fixed 3 s; 429 honours `retry_after`                                     | [read] [bot.ts L547-L622](https://github.com/grammyjs/grammY/blob/v1.48.0/src/bot.ts#L547-L622)                                                                                                                                                                                                                                                                                                                                                                    |
| @grammyjs/runner 2.0.3                    | Until `maxRetryTime` (15 h), then throws                       | Exponential from 100 ms, uncapped, no jitter                             | [read] [runner.ts L220-L273](https://github.com/grammyjs/runner/blob/v2.0.3/src/runner.ts#L220-L273)                                                                                                                                                                                                                                                                                                                                                               |
| telegraf 4.16.3                           | Yes for network errors, 429 and 5xx; other errors stop polling | Fixed `retry_after ?? 5` s                                               | [read] [polling.ts L28-L67](https://github.com/telegraf/telegraf/blob/v4.16.3/src/core/network/polling.ts#L28-L67)                                                                                                                                                                                                                                                                                                                                                 |

**More on `@discordjs/ws`:**

- The gateway URL is fetched once at login, and reconnects reuse it, so no REST call can fail mid-reconnect. [read] [WebSocketShard.ts L183-L191](https://github.com/discordjs/discord.js/blob/%40discordjs/ws%401.2.3/packages/ws/src/ws/WebSocketShard.ts#L183-L191)
- `ECONNRESET`, `ECONNREFUSED`, `ETIMEDOUT` and `EAI_AGAIN` are swallowed. `ENOTFOUND` is emitted as an error. [read] [WebSocketShard.ts L712-L720](https://github.com/discordjs/discord.js/blob/%40discordjs/ws%401.2.3/packages/ws/src/ws/WebSocketShard.ts#L712-L720), [constants.ts L79](https://github.com/discordjs/discord.js/blob/%40discordjs/ws%401.2.3/packages/ws/src/utils/constants.ts#L79)
- Only authentication, shard, version and intent close codes stop it. [read] [WebSocketShard.ts L758-L818](https://github.com/discordjs/discord.js/blob/%40discordjs/ws%401.2.3/packages/ws/src/ws/WebSocketShard.ts#L758-L818)
- A REST failure during `login()` is rethrown and not retried by discord.js. [read] [WebSocketManager.js L172-L174](https://github.com/discordjs/discord.js/blob/14.28.0/packages/discord.js/src/client/websocket/WebSocketManager.js#L172-L174)
- The same behaviour is in the installed bundle. [read] (`node_modules/@discordjs/ws/dist/index.js:570`, `:760-763`, `:904-907`)

**Slack's guidance** [read] [Using Socket Mode](https://docs.slack.dev/apis/events-api/using-socket-mode):

- "Expect disconnects."
- Connections refresh "once every few hours". `disconnect` messages carry `warning` (about 10 s ahead), `refresh_requested` or `link_disabled`.
- Up to 10 concurrent connections are allowed.
- Reconnect "as quickly as possible", and use extra connections for uptime.
- `&debug_reconnects=true` gives 360-second connections for testing. This is useful for a reconnect test against real Slack. [inferred]
- These quotes were read through a fetch summary. The page did not show any backoff advice. [unverified beyond that]

## 4. Network signals from the Rust desktop app

**Architecture.** The desktop app "is a client of the web host's authenticated API, never of the runtime directly". [read] ([desktop development](../../apps/docs/src/content/docs/contribute/desktop-development.mdx), line 10)

The web host and runtime may be remote, so a network change seen by the desktop app says nothing about the runtime's network. It only helps when both run on the same Mac, and headless servers have no desktop. [inferred]

**Crates, if it is ever wanted** [read, crates.io metadata on the snapshot date]:

| Crate                            | macOS mechanism                                                                                                         | Version | License        | Notes                                                                                                                                                                                                                                                                                                                                        |
| -------------------------------- | ----------------------------------------------------------------------------------------------------------------------- | ------- | -------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `system-configuration` (Mullvad) | `SCDynamicStore` with notification keys and a run-loop source, plus `SCNetworkReachability`                             | 0.8.0   | MIT/Apache-2.0 | About 235M downloads. [source](https://github.com/mullvad/system-configuration-rs/blob/53a45d9aecae7ac564e6c8c54e227335a44d1a57/system-configuration/src/dynamic_store.rs#L259-L275), [example](https://github.com/mullvad/system-configuration-rs/blob/53a45d9aecae7ac564e6c8c54e227335a44d1a57/system-configuration/examples/watch_dns.rs) |
| `if-watch` (libp2p)              | `system-configuration` SCDynamicStore with `State:/Network/Interface/.*/IPv.`; rtnetlink on Linux; IP Helper on Windows | 3.2.2   | MIT/Apache-2.0 | [apple.rs](https://github.com/libp2p/if-watch/blob/master/src/apple.rs#L141-L159)                                                                                                                                                                                                                                                            |
| `netwatcher`                     | Raw PF_ROUTE socket on macOS; netlink on Linux; its own Windows module                                                  | 0.8.0   | MIT            | Callback, blocking or async API; sends the initial state, then diffs. [lib.rs](https://github.com/thombles/netwatcher/blob/HEAD/src/lib.rs#L136-L143)                                                                                                                                                                                        |
| `networkframework`               | NWPathMonitor through a Swift bridge                                                                                    | 0.15.0  | MIT/Apache-2.0 | First published May 2026, about 555 downloads. [repo](https://github.com/doom-fish/networkframework-rs)                                                                                                                                                                                                                                      |
| `objc2-network`                  | —                                                                                                                       | 0.0.0   | —              | Reserved name; no bindings yet                                                                                                                                                                                                                                                                                                               |

The desktop's `Cargo.lock` already contains `objc2-*`, `block2`, `dispatch2` and `core-foundation`, all pulled in by the UI stack. So hand-written `nw_path_monitor` bindings would add no new crates. [read] (`apps/desktop/Cargo.lock`) Using them is still more code than `system-configuration`. [inferred]

A nudge would be a POST to a new authenticated web-host endpoint that the runtime fans out. That endpoint would also need a web-side equivalent for parity, and the web app has no OS signal beyond `online` and `offline` events. This is one more reason to keep detection in the runtime. [inferred]

## 5. Backoff policy and resetting it on network change

- **AWS, "Exponential Backoff and Jitter"** (Marc Brooker, 2015). [read] [AWS Architecture Blog](https://aws.amazon.com/blogs/architecture/exponential-backoff-and-jitter/)
  - Full jitter: `sleep = random_between(0, min(cap, base * 2 ** attempt))`.
  - Decorrelated jitter: `sleep = min(cap, random_between(base, sleep * 3))`.
  - No jitter is "the clear loser".
- **gRPC connection backoff** [read] [connection-backoff.md L22-L56](https://github.com/grpc/grpc/blob/1edfb952d0aa12bdc154e85eab24e87621292366/doc/connection-backoff.md#L22-L56):
  - Parameters: `INITIAL_BACKOFF` 1 s, `MULTIPLIER` 1.6, `JITTER` ±0.2, `MAX_BACKOFF` 120 s, `MIN_CONNECT_TIMEOUT` 20 s.
  - The backoff resets once a connection succeeds.
  - The spec itself says nothing about network changes.
- **Resetting on network change in grpc-java** [read]:
  - `ManagedChannel.resetConnectBackoff()` exists to "short-circuit the backoff timer and make them reconnect immediately … primarily intended for Android … notify gRPC that the network is now available". [ManagedChannel.java L113-L145](https://github.com/grpc/grpc-java/blob/v1.86.0/api/src/main/java/io/grpc/ManagedChannel.java#L113-L145)
  - `AndroidChannelBuilder` listens for network availability and calls `enterIdle()`, which discards the subchannels and their backoff. [AndroidChannelBuilder.java L307-L335](https://github.com/grpc/grpc-java/blob/v1.86.0/android/src/main/java/io/grpc/android/AndroidChannelBuilder.java#L307-L335)
- **Chromium's GCM client** [read]:
  - When the network goes away it stops retrying and waits.
  - On any other network change it makes one canary attempt that bypasses the backoff without resetting it; a failed canary does not add to the delay.
  - [connection_factory_impl.cc L236-L249](https://github.com/chromium/chromium/blob/f29ef6836a8eb8e1fb5e7f1f1b9ee3556058caf1/google_apis/gcm/engine/connection_factory_impl.cc#L236-L249), [L287-L301](https://github.com/chromium/chromium/blob/f29ef6836a8eb8e1fb5e7f1f1b9ee3556058caf1/google_apis/gcm/engine/connection_factory_impl.cc#L287-L301)
- **Chromium's WebSocket throttler** uses randomized exponential delays and does not watch network changes. [read] [websocket_throttler.cc L46-L54](https://github.com/chromium/chromium/blob/c3f42a993c4ced9ddb7bb9b8b00f233bad79a177/services/network/websocket_throttler.cc#L46-L54)

**For Raphie [inferred]:**

- Use gRPC's numbers with a lower cap: 1 s, ×1.6, ±20 %, capped at 30 s, and reset after a successful connect. 30 s rather than 120 s, because there are three or four connections per bot, not a fleet hammering one server.
- On a nudge, follow GCM: cut the current sleep, make one immediate attempt, and if it fails, resume the previous backoff step without increasing it. This stops a flapping interface from forcing a reconnect every few seconds.
- Debounce nudges by about 1 s, since one Wi-Fi switch fires several events.

## 6. Slack Socket Mode, confirmed and upstream

**Read in the installed 2.0.7** (`node_modules/@slack/socket-mode/dist/src/SocketModeClient.js`):

- `retrieveWSSURL` sets `isRecoverable = false` for `ErrorCode.RequestError` and `ErrorCode.HTTPError`, and rethrows (lines 207-240). [read]
- `delayReconnectAttempt` waits `clientPingTimeoutMS × consecutiveFailures`, so 5 s, 10 s, 15 s and so on. It then calls `cb.apply(this).then(res)` with no rejection handler (lines 187-203). [read]
- The `close` handler reconnects through `delayReconnectAttempt(this.start)`. It emits `Disconnected` only when auto-reconnect is off or the client is shutting down (lines 104-112). [read]
- **But the `WebClient` retries first.** The constructor installs `retryConfig = { retries: 100, factor: 1.3 }` (lines 94-97). [read]
  - `WebClient.makeRequest` wraps every call in `p-retry` and throws network failures as a plain `RequestError`, not `AbortError`, so p-retry retries them (`node_modules/@slack/web-api/dist/WebClient.js:509-521`). [read]
  - `retry` defaults are `minTimeout` 1000, `maxTimeout` Infinity, `randomize` false, and the delay is `minTimeout × factor^attempt` (`node_modules/retry/lib/retry.js:19-22`, `:54-55`). [read]
  - **[ran]** Under Bun 1.4.4, `apps.connections.open` against a closed loopback port was retried 4 times in 6 s and was still retrying. So `RequestError` reaches `retrieveWSSURL` only after 100 attempts.
- **No request timeout.** `WebClient` defaults to `timeout = 0` (`WebClient.js:128`). If a connect hangs instead of being refused (for example SYNs dropped while the network changes), the retry loop waits on that request for as long as the OS lets it. [read; the hang itself is inferred, not reproduced]
- **Crash, not hang, on the unrecoverable path.** **[ran]** Bun 1.4.4 exits with status 1 on an unhandled rejection, and Raphie registers no `unhandledRejection` handler (`rg` over `packages/runtime/src`). If `retrieveWSSURL` ever rejects inside the reconnect path, for example on a `PlatformError` such as `invalid_auth`, the runtime process exits. [inferred]
- **Unexplained part of the incident.** The silent never-reconnects outcome fits the long uncapped backoff or a hung request better than the unrecoverable path. It was not reproduced, and the incident logs were not available. [inferred]

**Upstream** [read] (`gh release list -R slackapi/node-slack-sdk`; release notes):

| Release                                                                                         | Date       | Relevant change                                                                          |
| ----------------------------------------------------------------------------------------------- | ---------- | ---------------------------------------------------------------------------------------- |
| [3.0.0](https://github.com/slackapi/node-slack-sdk/releases/tag/%40slack%2Fsocket-mode%403.0.0) | 2026-07-14 | Replaces `ws` with undici's WebSocket; `undici` becomes a peer dependency; typed errors  |
| [3.0.1](https://github.com/slackapi/node-slack-sdk/releases/tag/%40slack%2Fsocket-mode%403.0.1) | 2026-08-27 | Socket-leak fix; the close handler schedules at most one reconnect                       |
| [3.1.0](https://github.com/slackapi/node-slack-sdk/releases/tag/%40slack%2Fsocket-mode%403.1.0) | 2026-09-30 | Supports `undici@^8`; pins the WebSocket to HTTP/1.1; fixes a spurious ping/pong warning |
| [3.1.1](https://github.com/slackapi/node-slack-sdk/releases/tag/%40slack%2Fsocket-mode%403.1.1) | 2026-10-30 | Fixes an orphaned close timer that caused duplicate reconnects                           |
| [3.2.0](https://github.com/slackapi/node-slack-sdk/releases/tag/%40slack%2Fsocket-mode%403.2.0) | 2026-11-10 | See below                                                                                |

3.2.0 fixes the unhandled rejection when `disconnect()` races a pending reconnect ([#2656](https://github.com/slackapi/node-slack-sdk/issues/2656)) and opens the replacement connection right away on `warning` or `refresh_requested` ([#2767](https://github.com/slackapi/node-slack-sdk/issues/2767)). Its notes say "a reconnect that fails for good still rejects as before, with its cause".

**On current `main`** ([`a9797b17`](https://github.com/slackapi/node-slack-sdk/blob/a9797b17c5b97505483b6f292001fa9f70d4ab8c/packages/socket-mode/src/SocketModeClient.ts)):

- `WebAPIRequestError` and `WebAPIHTTPError` are still `isRecoverable = false` ([L334-L367](https://github.com/slackapi/node-slack-sdk/blob/a9797b17c5b97505483b6f292001fa9f70d4ab8c/packages/socket-mode/src/SocketModeClient.ts#L334-L367)).
- The async `close` listener rethrows anything other than `SMConnectAbortedError` ([L167-L183](https://github.com/slackapi/node-slack-sdk/blob/a9797b17c5b97505483b6f292001fa9f70d4ab8c/packages/socket-mode/src/SocketModeClient.ts#L167-L183)).
- The same `{ retries: 100, factor: 1.3 }` default is still set (L151-L153).

**Not fixed upstream, and not reported as such.** [read, `gh search issues`]

- No issue asks for `RequestError` to be recoverable or for a cap on the retry delay.
- Related closed issues:
  - [#1500](https://github.com/slackapi/node-slack-sdk/issues/1500): no reconnect after an `apps.connections.open` error; the only fix was a restart.
  - [#1652](https://github.com/slackapi/node-slack-sdk/issues/1652): stops responding after some time.
  - [#1243](https://github.com/slackapi/node-slack-sdk/issues/1243): disconnections not handled gracefully.

**`@chat-adapter/slack` 4.45.0** [read] (`node_modules/@chat-adapter/slack/dist/index.js:3029-3089`, `index.d.ts:717`, `:1001`; upstream [index.ts L2779-L2821](https://github.com/vercel/chat/blob/990411ea2b6b3aeb01ef0bcf44cd2e0ccb320b93/packages/adapter-slack/src/index.ts#L2779-L2821)):

- It depends on `@slack/socket-mode` `^2.0.5` ([package.json](https://github.com/vercel/chat/blob/990411ea2b6b3aeb01ef0bcf44cd2e0ccb320b93/packages/adapter-slack/package.json)).
- `socketClient` is `private`, and only `slack_event` is listened to.
- `socketTransportOptions()` forwards only `agent`, `tls` and `slackApiUrl`. A code comment says `retryConfig` is deliberately not forwarded.
- There is no public option or event for reconnect state.
- The hook is the **`protected startSocketMode()`**. A Raphie subclass can build its own `SocketModeClient` with `autoReconnectEnabled: false`, a bounded `clientOptions.retryConfig` such as `{ retries: 2, maxTimeout: 5000, randomize: true }`, and `clientOptions.timeout` around 15 s. It can listen for `connected` and `disconnected`, and drive its own backoff. It must still register the same `slack_event` routing that the base method does. [inferred]
- **Caution:** `startSocketMode` is internal API, and bumping the adapter may break the subclass. [inferred]

**`@chat-adapter/discord` 4.45.0** [read] ([index.ts L2344-L2443](https://github.com/vercel/chat/blob/990411ea2b6b3aeb01ef0bcf44cd2e0ccb320b93/packages/adapter-discord/src/index.ts#L2344-L2443)):

- `runGatewayListener` creates a local discord.js `Client`, listens to `ClientReady` and `Error` only to log them, and destroys the client when the listener's duration ends.
- Login errors are caught and logged.
- The protected `setupLegacyGatewayHandlers(client, …)` receives the client, so a subclass could attach `ShardDisconnect` and `ShardReconnecting` events to report status. [inferred]

## 7. Raphie's current code paths

| Channel  | Where                                                                                                                                         | What it does                                                                                                                                                   | Gap                                                                                                          |
| -------- | --------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Slack    | `packages/runtime/src/infrastructure/slack/bridge.ts:333-350` and `packages/runtime/src/domains/channels/infrastructure/bot-slack.ts:199-240` | Calls `chat.initialize()` once and relies on the SDK to keep reconnecting. The supervisor sets `connected = true` once and never learns of a later disconnect. | Uncapped SDK backoff (§6), no request timeout, and status that goes stale                                    |
| Discord  | `packages/runtime/src/infrastructure/discord/bridge.ts:340-356`                                                                               | Runs an hour-long gateway listener in a loop with a 5 s pause between runs; the shard reconnects internally every 500 ms                                       | No backoff during long outages (2 connect attempts a second), and a network change does not shorten anything |
| Telegram | `packages/runtime/src/infrastructure/telegram/bridge.ts:357-407` and `api.ts:127-142`                                                         | Backoff from 1 s doubling to 30 s; honours 429 `retry_after`; request timeout 45 s; reports problems through `onProblem`                                       | No jitter, and the sleep and the in-flight poll cannot be cut short by a nudge                               |

**Suggested shape [inferred]:**

- **One shared `NetworkSignals` service** in the channels domain's infrastructure. It owns the timer-drift and interface-diff checks and, later, the optional OS sources, and it emits `changed`.
- **One `Reconnector` helper**: capped jittered backoff, an abortable sleep, `nudge()` (GCM-style canary) and `succeeded()` (reset).
- **Each channel supervisor** uses one `Reconnector` per connection and reports the real connection state to the existing status surface.

Tests can drive both pieces with fake timers and a fake interface list, so they need no network.

## Not verified

- The incident's actual failure path. No logs were available. Of the explanations above, the uncapped backoff and the missing request timeout fit the evidence best.
- Behaviour of the `ws` package Slack uses (and of `@discordjs/ws`) under Bun when the network drops mid-connection.
- NWPathMonitor or SCDynamicStore from a launchd agent, and anything on Windows.
- The `route -n monitor` output while interfaces actually change. Only the idle `RTM_MISS` output was seen.
- Whether `@discordjs/rest` retries the `/gateway/bot` call at login.

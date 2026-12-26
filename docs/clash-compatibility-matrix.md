# Clash compatibility matrix

The field and local engine tests below passed with sing-box 1.14.11 and yaml 2.9.1. For the current build, see the [runtime versions](../release/versions.json) and [dependency lockfile](../manager/package-lock.json).

Feiyu parses Clash input locally and maps the supported fields into a sing-box configuration. The importer reports unsupported fields by path and checks the resulting configuration with the kernel before saving. The matrix covers the supported subset of Mihomo behavior.

## Nodes

| Input | Mapping / limits | Evidence |
| --- | --- | --- |
| name/type/server/port | Unique tags; five protocol types; valid host and 1..65535 port | advanced fixture and baseline five-protocol test |
| SS cipher/password | method/password | fixture ss-obfs, ss-v2ray; baseline SS |
| Trojan/Hysteria2/AnyTLS password | password; TLS enabled | advanced fixture |
| VLESS uuid, tls | uuid; explicit TLS true/false | grpc/reality fixture and plain-TLS-off variant |
| sni/servername | tls.server_name; conflicting aliases reject | TLS/WS/gRPC fixture |
| skip-cert-verify, alpn | tls.insecure, tls.alpn; typed booleans/lists | WS verification=false and Hy2 verification=true |
| client-fingerprint | tls.utls; unsupported fingerprint values rejected by kernel; not accepted on Hysteria2 | WS/Reality fixture |
| VLESS reality-opts | public-key (43 base64url characters), short-id (0..16 even hex digits); requires TLS and certificate verification | reality fixture |
| VLESS flow | only xtls-rprx-vision; requires TLS and TCP | reality fixture |
| VLESS packet-encoding | xudp / packetaddr | grpc fixture and variant |
| network | TCP / WS / gRPC; only Trojan/VLESS; native outbound transport | fixture and plain TCP variant |
| ws-opts | path, string headers, max-early-data, early-data-header-name | tls-ws fixture |
| grpc-opts | grpc-service-name | grpc fixture |
| udp | only explicit true; false rejects | tls-ws fixture; omission uses engine defaults |
| tfo | boolean tcp_fast_open; not accepted on Hysteria2 | true/false variants |
| Hysteria2 up/down | integer Mbps 1..1,000,000 | hy2 fixture |
| Hysteria2 obfs | salamander + obfs-password | hy2 fixture |
| AnyTLS session options | idle-session-check-interval / idle-session-timeout integer seconds; min-idle-session integer | anytls fixture |
| SS obfs plugin | mode http/tls and explicit host -> obfs-local | fixture and TLS variant |
| SS v2ray-plugin | explicit mode=websocket, host, path, mux boolean; optional TLS boolean | TLS/mux-off fixture; plain/mux-on variant |

Plugin options containing semicolons or equals signs are rejected to avoid SIP003 option injection. The [sing-box 1.14.11 v2ray-plugin implementation](https://github.com/SagerNet/sing-box/blob/v1.14.11/transport/sip003/v2ray.go) ignores `skip-cert-verify` in plugin options, so Feiyu rejects it even if the kernel accepts the string. Specify `host`, `path` and `mux` explicitly to avoid differences in defaults. The importer rejects ECH, certificate fingerprints, custom certificates, multiplex/smux, dialer chains, HTTP/H2/XHTTP, port ranges and unlisted options.

## Groups

| Input | Result |
| --- | --- |
| select | selector, same ordered members and default (first member if omitted) |
| url-test | urltest, same members, URL, required interval seconds and optional tolerance |
| Nested group references | Validated for missing targets and cycles, preserved without flattening |
| First select group | Tag mapped to the common primary selector; all references remapped consistently |
| Only url-test groups | Common selector exposes groups before leaves and defaults to the first group |
| No groups | Existing automatic-plus-nodes selector behavior |
| DIRECT | Common direct outbound |
| REJECT group member | Rejected; no equivalent modern block outbound |
| fallback/load-balance/relay/providers/filter/lazy/etc. | Rejected by option path |

Nested select menus are available on the node page. `/api/select` accepts optional `group` alongside `name`; invalid/nonmember/urltest choices reject. Primary and nested choices are stored per subscription, restored and read back, including when the core cache is disabled. Store records remain schemaVersion 1 with optional `groupSelections`.

## Routing

Supported ordered rules: DOMAIN, DOMAIN-SUFFIX, DOMAIN-KEYWORD, IP-CIDR, IP-CIDR6, SRC-IP-CIDR, DST-PORT, SRC-PORT, NETWORK (tcp/udp), PROCESS-NAME, PROCESS-PATH, and a single terminal MATCH. Targets may be node/group, DIRECT or REJECT. REJECT becomes action=reject; other targets become action=route with remapped outbound tags. CIDRs/ports are validated. Rule count is bounded at 20,000.

Merge order is explicit:

1. Baseline non-route actions (sniff/resolve/reject/hijack), mode controls and private-IP protection, preserving their relative order.
2. Imported rules, preserving source order, including terminal MATCH.
3. Remaining common rules and common final.

Thus common safety/mode rules intentionally outrank the subscription. MATCH can shadow the remaining common rules. An unconditional common terminal route rejects the merge as ambiguous. `no-resolve` rejects because baseline resolution precedence cannot preserve it. GEOIP, GEOSITE, RULE-SET, providers, logical rules and all unlisted types reject. JSON outbounds-only imports retain original common rules.

## DNS

Supported fields: enable=true, ipv6 boolean, enhanced-mode=redir-host, respect-rules=false, nameserver, default-nameserver and nameserver-policy. Each pool must contain exactly one resolver (string or one-element list); multiple upstream scheduling/fallback semantics are rejected. A nameserver is required when DNS is supplied.

Endpoints: bare IP/host or udp://, tcp://, tls://, https://; optional port; HTTPS path; optional #node/group/DIRECT reference. Credentials, URL queries, unsupported schemes and unknown outbound names reject. DIRECT references to a plain direct outbound become equivalent direct dial; custom direct outbound settings retain the detour. Non-IP DNS endpoints require a direct IP bootstrap default-nameserver, remapped to domain_resolver.

Domain policy keys: exact domain; +.example.test for root and arbitrary-depth subdomains; *.example.test for exactly one subdomain label. Rules reproduce the supported domain trie precedence (more-specific literals, then one-label wildcard, then suffix), not file order. +. is expanded into exact/suffix terminals; later writes to the same normalized terminal replace earlier ones. Other wildcard/geosite/rule-set patterns reject. Source reference: https://github.com/MetaCubeX/mihomo/blob/Meta/component/trie/domain.go .

Priority: baseline predefined/reject and mode rules, then imported domain policies, then imported default catchall. When source DNS exists, its policies/default replace baseline geographic/query-type/fake-IP selection. Baseline server definitions and default_domain_resolver remain available to common rules/node hostname resolution. Imported server tags are collision-safe. Source ipv6=false maps to ipv4_only; true/omission to prefer_ipv4.

respect-rules=true, fallback/fallback-filter, fake-IP mode/ranges/filters, hosts/listen/provider settings and all unlisted fields reject. These strategies cannot be claimed equivalent with the current mapping.

## Evidence

The [test instructions](../manager/README.md#常用命令) cover the unit and kernel tests. The UI check runs separately. Generated files are local to `docs/evidence/clash-compatibility/` and are excluded from Git and the portable ZIP.

| Coverage | Test | Local output |
|---|---|---|
| Field mapping, rejection cases and real kernel checks with the [advanced fixture](../manager/test/fixtures/subscriptions/advanced.json) | [clash-compatibility.test.mjs](../manager/test/unit/clash-compatibility.test.mjs) | `field-checks.json` |
| HTTP routing, DNS, group isolation and persistence | [clash-live-engine.test.mjs](../manager/test/unit/clash-live-engine.test.mjs) | `live-engine.json` |
| Group selection and responsive layout | [clash-groups-ui.mjs](../manager/test/e2e/clash-groups-ui.mjs) | `ui.json` and `groups-*.png` |

Use the running kernel version in `live-engine.json` to identify the tested build. The version label in `field-checks.json` is static. These local checks do not exercise remote handshakes with real subscription providers.

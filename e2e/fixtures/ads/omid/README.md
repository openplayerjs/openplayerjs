# OMID fixtures

Used by `e2e/ads-omid.spec.ts` to run the player against IAB's real OMID JS Session Client.

## `client/` — IAB's Session Client, unmodified

Sources from [Open-Measurement-JSClients](https://github.com/InteractiveAdvertisingBureau/Open-Measurement-JSClients)
at version 1.6.14 (commit `7ee13aad9d8fda2aa55bdb467eaeffbf18e5768f`), licensed under Apache 2.0
(`LICENSE`). Only the files the Session Client needs are copied: `src/common/*` and
`src/session-client/*`, minus what it never requires. They are not edited.

`client/common/version.js` is the one file that is not upstream's. Upstream generates it at build
time from `templates/version-js.template`.

`install-session-client.js` evaluates the sources as Closure modules and publishes
`window.OmidSessionClient` the way upstream's bundle does (frozen, under a version key and
`default`). It stands in for upstream's Closure Compiler build, so the repo needs none of its
toolchain.

To update: copy the same files from a newer tag, regenerate the `FILES` list in
`install-session-client.js` (the modules `src/session-client/*` transitively `goog.require`), set
the version in `client/common/version.js`, and update the commit above.

## `stand-in-service.js` — not the OM SDK

The OM SDK service script (`omweb-v1.js`) is licensed to IAB Tech Lab partners and cannot be
committed. This file replaces it with a recorder that speaks the same message protocol, using the
Session Client's own message classes: it answers `registerSessionObserver` with `sessionStart` and
`sessionFinish`, and logs every call, with its ad session id, to `window.omidService.calls`.

What this proves: the calls the player makes are ones the real Session Client accepts and sends.
What it cannot prove: that the real service or a verification script receives them, viewability
measurement, or the SDK's own validation. Run those against the real service script before relying
on them.

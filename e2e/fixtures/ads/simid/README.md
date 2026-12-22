# SIMID fixtures

IAB Tech Lab's sample SIMID creatives, used by `e2e/ads-simid-duration.spec.ts`, so the player is
tested against the reference creative rather than against a fake written to match it.

Sources from [SIMID](https://github.com/InteractiveAdvertisingBureau/SIMID) at commit
`a8467acda93059d86a2c76583f8237159460b595`, licensed under Apache 2.0 (`LICENSE`). They keep the repo's layout (`examples/simid_protocol.js`, `examples/creatives/*`) so
their relative script paths resolve. Only the files the extender needs are copied; the end-card
images it references (`../media/*.jpg`) are not, and answer 404.

The creatives are unedited. `simid_protocol.js` has two changes, marked in the file, that clear CodeQL alerts:

- it posts to the embedding page's origin (from `location.ancestorOrigins`, so these creatives do not work in Firefox) instead of `'*'`;
- it keeps pending resolve/reject callbacks in a `Map`, so a message id cannot name an inherited property.

`e2e/helpers/ads.ts` serves this folder at `https://creative.test/simid/`.

To update: copy the same files from a newer commit, reapply the changes above and update the commit.

# SIMID fixtures

IAB Tech Lab's sample SIMID creatives, used by `e2e/ads-simid-duration.spec.ts`, so the player is
tested against the reference creative rather than against a fake written to match it.

Sources from [SIMID](https://github.com/InteractiveAdvertisingBureau/SIMID) at commit
`a8467acda93059d86a2c76583f8237159460b595`, licensed under Apache 2.0 (`LICENSE`). They are not
edited, and they keep the repo's layout (`examples/simid_protocol.js`, `examples/creatives/*`) so
their relative script paths resolve. Only the files the extender needs are copied; the end-card
images it references (`../media/*.jpg`) are not, and answer 404.

`e2e/helpers/ads.ts` serves this folder at `https://creative.test/simid/`.

To update: copy the same files from a newer commit and update the commit above.

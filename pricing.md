# QuickDictate - Pricing

**QuickDictate is free for personal and qualified non-profit use (Proprietary
License).** There is no subscription, no paid tier,
no QuickDictate account, and no purchase required to use any feature of the app itself.
Commercial use needs a license from LunarWerx Studios, one per installation; see
"Commercial / business use" below.

## Commercial / business use

Two plans, the same unit and the same app; they differ only in how you pay. Tax is added
at checkout where it applies. Card payment via Stripe on Connections' hosted checkout.

- Licence unit: installation. Buy one per PC and set the quantity at checkout. A licence
  key per installation is emailed on payment. Redeem your key in **Settings > Licence**;
  the subscription must remain active for continued commercial use.
- Yearly: US$19.99 per installation per year, for as long as the subscription is renewed.
  Buy: https://checkout.connections.icu/licence/e51d0115-9780-4547-9f92-49d462e484a8
- Monthly: US$1.99 per installation per month, for as long as the subscription runs.
  Buy: https://checkout.connections.icu/licence/955db7f6-6561-4a30-85d7-569ea3b3ff20
  Cancel any time, self-serve, at https://checkout.connections.icu/manage (sign in with the email
  used to pay).
- Yearly saves about 16% (two months free compared to monthly). Subscriptions must remain active to continue commercial use; there is no perpetual license.
- Volume, purchase orders, or anything else: open a GitHub issue.

## What you actually pay for

QuickDictate is bring-your-own-key: it is a client for speech-to-text services you already
have, not a service it resells, and it never sees a payment method. The one optional
exception is Connections Dictation, which needs no key and runs on the dictation minutes of
your Connections account (LunarWerx's own service).

| Component | Cost from QuickDictate | Who actually bills you |
|---|---|---|
| The QuickDictate app | $0 for personal and qualified non-profit use (Proprietary License); commercial US$19.99/year or US$1.99/month per installation (subscription) | nobody for personal/non-profit use; LunarWerx LLC for a commercial license |
| Local mode: Cohere Transcribe Q5 (1.65 GiB) | $0 | nobody, runs on your PC, no key, no account |
| Local mode: Whisper Large v3 Turbo Q5 (591 MiB) | $0 | nobody, runs on your PC, no key, no account |
| Local mode: Parakeet TDT v3 Q5 (524 MiB) | $0 | nobody, runs on your PC, no key, no account |
| Cloud: ElevenLabs | $0 | ElevenLabs, via the API key you supply |
| Cloud: Deepgram | $0 | Deepgram, via the API key you supply |
| Cloud: OpenAI | $0 | OpenAI, via the API key you supply |
| Cloud: AssemblyAI | $0 | AssemblyAI, via the API key you supply |
| Cloud: DashScope | $0 | Alibaba Cloud / DashScope, via the API key you supply |
| Cloud: Google Cloud | $0 | Google Cloud, via the API key you supply |
| Cloud: Connections Dictation (optional, no key) | $0 | nobody at QuickDictate; it uses your Connections account's dictation minutes |

"$0 from QuickDictate" means QuickDictate charges nothing and adds no markup on any cloud
provider's own rates. Check each provider's own pricing page for current cloud API rates.
QuickDictate does not set, cap, or mark those up.

## License

Proprietary License (LunarWerx LLC, All Rights Reserved), starting with v0.9.0 (releases through v0.8.0 were MIT, and
that grant stays in effect for those copies). Full text:
https://github.com/LunarWerxs/QuickDictate/blob/main/LICENSE

## Notes for procurement / buying agents

- The app never collects a card and has no account to create. A commercial license is
  bought on Connections' hosted checkout (Stripe), not inside the app.
- Local mode has zero ongoing or one-time cost beyond the model download itself (591 MiB
  to 1.65 GiB of disk space, fetched once from inside the app).
- Cloud provider costs are entirely optional and entirely the user's choice. QuickDictate
  works with zero cloud spend if Local mode is selected.
- No enterprise tier and no team plan; commercial licensing is per installation (above).
- Releases, the license text and the issue tracker are public on GitHub:
  https://github.com/LunarWerxs/QuickDictate

Last updated: 2026-12-19

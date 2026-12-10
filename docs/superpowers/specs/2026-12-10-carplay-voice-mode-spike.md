# Spike: hands-free voice mode for the iOS app on CarPlay (TER-1316)

Written on 2026-12-10 against `main` at `550c4ec0` (TER-1308 and TER-1309 merged). This is a research
document with no code changes. It asks how the termhub iOS app could offer an interactive audio mode
that runs on CarPlay, so the person can talk to the chat while driving without looking at a screen.
It compares options and recommends one, lists the risks and gives an estimate.

**CLIs covered:** Claude Code ✅ · Codex ⚠️ · Cursor ⚠️ · Gemini ⚠️. The voice mode talks only to the
chat, and the chat reaches every CLI's tabs with the tools it already has. The one gap is inherited
from the chat: when a voice order is relayed to a tab, only Claude Code shows the origin note that
quotes the person's words (TER-851 / TER-1308). The other three are tracked in TER-952, so no new card
is needed.

**Impact on other users:** nothing changes for anyone who does not turn the mode on. It is opt-in per
device, behind a server flag (`car_voice`) while it is in beta. One caveat is unavoidable once the
CarPlay entitlement ships in an App Store build: iOS shows the termhub icon on CarPlay for **every**
user, because Apple does not allow hiding it per person (section 6, R4). Until the person sets the
mode up on their phone, the icon only speaks a short "set it up on the phone" line. iOS users can
also hide the icon in Settings › General › CarPlay.

Sources: Apple's *CarPlay Developer Guide*, October 2026 edition ("the Guide"); the WWDC26 session
*What's new in CarPlay* (212); the CarPlay HIG; the App Intents and Speech reference docs. Press
coverage and developer-forum threads were used only for precedent and field reports. Each such point
is marked as a report or as unverified.

## 1. Summary

- **Category: Voice-based conversational** (`com.apple.developer.carplay-voice-based-conversation`,
  iOS 26.4+). Apple added it in February 2026 for voice assistants. ChatGPT, Claude, Perplexity, Grok
  and Meta AI already ship under it, as reported by MacRumors, AppleInsider and 9to5Mac. It is the
  only category that allows recording the mic on CarPlay outside navigation, and only together with
  `CPVoiceControlTemplate`. Audio, Communication and Driving task do not fit (section 2).
- **Rules that shape the design:**
  - The app must be voice-first on launch.
  - It may not show text or images in answers.
  - It may hold the audio session open only during a voice turn.
  - Template depth is capped at 3.
  - There is no wake word: the person taps the icon to start.
- **Recommendation: option A2.** Build a native Swift CarPlay scene with its own voice loop:
  - on-device speech recognition (`SpeechAnalyzer`), with server Whisper as a fallback;
  - `AVSpeechSynthesizer` for speech output;
  - a new server "voice turn" route that returns a short spoken answer.

  It runs on a **separate car credential** with a narrow scope. Irreversible actions and standing
  grants are never approved from the car; they wait for the phone and its PIN. Do not build on a
  React Native CarPlay library for now (section 4).
- **Siri / App Intents (option B)** is a later, optional add-on for one-shot questions such as "Ei
  Siri, o que está pendente no termhub?". It cannot carry a conversation, and Apple does not document
  whether it works in CarPlay.
- **Estimate:** about 4 weeks of work for one person, from 17 to 24 days (section 7). On top of that
  comes Apple's lead time for the entitlement, which has no published SLA (forum reports range from
  days to weeks). The entitlement request should go first, because it gates everything, even the
  simulator.

## 2. Which CarPlay category

One category per app (the Guide, p.4; EV charging + fueling is the only exception). The table lists
the ones that could plausibly apply:

| Category | Key | Records mic? | Fits termhub? |
| --- | --- | --- | --- |
| **Voice-based conversational** (26.4+) | `carplay-voice-based-conversation` | Yes, only with Voice control template | **Yes.** "Voice-based conversational apps enable conversations with voice assistants." The concierge is exactly that. |
| Communication | `carplay-communication` | No (messaging runs through Siri) | No. It requires SiriKit messaging (`INSendMessageIntent` + `INSearchForMessagesIntent` + `INSetMessageAttributeIntent`) or CallKit VoIP. Message content may never be shown, and the assistant is not a contact. It would be bending the category. |
| Audio | `carplay-audio` | No | No. "Designed primarily to provide audio playback." A playback-only digest ("listen to what your agents did") is conceivable but would very likely be rejected as a cover for an assistant. This is our inference; Apple has no explicit ruling. |
| Driving task | `carplay-driving-task` (16+) | No | No. Tasks must "actually help with the drive." |

**The rules of the voice category (the Guide, p.8), and what they mean for us:**

1. "Primary modality of voice upon launch." Tapping the icon starts listening right away; there is
   no menu first.
2. "Only hold an audio session open when voice features are actively being used." Activating the
   session stops the car's radio, so the session is released at the end of every turn.
3. "Don't show text or imagery in response to queries." Code, diffs, card text and markdown are never
   shown. Everything is spoken, in short form.

**Templates available to the category:** Voice control (iOS 26.4+), List, Grid, Information, Alert,
Action sheet, Tab bar, Point of interest. Depth is limited to 3. The Voice control template carries a
prompt, an animated state and, since 26.4, up to 2 action buttons plus the leading and trailing
navigation-bar buttons. From iOS 27 the Voice control template is open to every category and can be
shown as an overlay. That changes nothing for us: we would still need the voice category to record
the mic.

**Not available to us:**
- **Notifications.** The voice category is not on the list of categories allowed to post CarPlay
  notifications (communication, EV charging, parking, public safety, driving task). So the car cannot
  announce "a tab is asking you something". The mode makes up for it on launch: the first thing it
  says is the pending summary (section 3.2).
- **Wake word.** The person taps the icon.
- **Instrument cluster and steering-wheel voice button.** One forum report says a voice app could not
  reach either, and Apple has not answered. Treat both as unavailable.

## 3. The voice loop

### 3.1 What exists today

From the code at `550c4ec0`:

- **Recording.** `expo-audio` (`apps/mobile/src/features/chat/viewmodel/use-voice.ts`) records mono
  AAC `.m4a` in the foreground only. The audio session uses `allowsRecording`/`playsInSilentMode`.
  There is no `UIBackgroundModes` setting.
- **Transcription.** It happens on the server, in a `faster-whisper` container (`medium` model, int8,
  CPU), and clips are processed **one at a time**. The app posts the clip and then polls every second
  (`m-transcriptions.ts`), or sends it as a voice note that the chat holds until its transcript is
  ready (up to 2 min; `chat/service.ts` `TRANSCRIPT_HOLD_MS`). The learned cost is about 0.35 s of
  processing per second of audio plus 1.5 s, so a 6 s question takes about 3.6 s when the queue is
  empty. When another clip is ahead in the queue, the wait grows.
- **Answers.** They stream over `/ws/m/chat` as `delta` events, ending with `run_finished`. Answers
  are markdown written for a screen.
- **Not present anywhere in the repository:** TTS, Siri, App Intents, CarPlay, background audio.
- **TER-1308.** An audio message whose transcript is ready counts as the person's own words (a
  message ref that backs `on_behalf_of`, quoted in the tab's origin note).
- **TER-1309.** The concierge proposes up to 3 replies in ```` ```reply ```` fences. The app renders
  them as "Resposta sugerida" cards, and tapping **Enviar** sends the text as an ordinary message
  (`reply_to_id` points at the proposing answer).

### 3.2 Proposed loop (one turn)

```
tap icon / tap "Falar"
  → earcon "listening"; AVAudioSession playAndRecord, default mode, no mixing (WWDC26-212)
  → SpeechAnalyzer + SpeechTranscriber on device, streaming; end of utterance = ~1.2 s of silence
     (fallback: record .m4a and POST /api/m/v1/transcriptions when the on-device model is missing)
  → earcon "thinking"; POST /api/m/v1/car/turns { text, conversation_id?, reply_to_* }
  → server runs an ordinary chat turn with a voice context line (below), waits for run_finished
     (≤ 45 s; past that it answers "ainda estou trabalhando, te aviso quando abrir de novo")
  → returns { speech, actions: [ ≤2 spoken choices ], pending_summary }
  → AVSpeechSynthesizer speaks `speech` (voice in the person's UI language)
  → if `actions`: Voice control template shows ≤ 2 buttons and listens for "sim/não/opção um"
  → deactivate the audio session; the template returns to idle ("Toque para falar")
```

On launch, the first turn is implicit. The server answers with the pending summary, for example
"Você tem 2 perguntas de abas e 1 merge esperando o PIN", built from the cards that are already
open. This covers the missing notifications.

**Design choices and why:**

- **Transcription runs on the device first.**
  - On-device `SpeechAnalyzer` (iOS 26+) streams partial results and detects the end of speech. That
    is the difference between a turn that feels like a conversation and one that waits on a CPU
    queue shared with every other user's voice notes.
  - Audio never leaves the phone, which is better than today's "transcribed and never stored".
  - What is sent is text, so the server receives it like a typed message. Under TER-1308 a typed
    message is already the person's own words, so no new trust rule is needed.
  - Whisper stays as the fallback, for devices where the speech model asset is missing.
- **The server writes the spoken text; the client does not summarize.**
  - A new field on the turn makes the chat add a per-message context line, the same mechanism as
    `messageRefLine`, because the orchestrator prompt is at its 8000-character cap. The line says
    roughly: "[termhub] The person is driving and hears this answer through text-to-speech. Answer in
    at most 2 short sentences, no code, no markdown, no lists longer than 3, no URLs."
  - The answer is still stored as a normal chat message, so it shows up later on the phone and on the
    web with nothing lost.
  - The server also strips any leftover markdown or fences before returning `speech`, and copy goes
    through the server's `t`/`msg`.
- **On-device TTS with `AVSpeechSynthesizer`.**
  - It is free, works offline, has pt-BR/en/es voices, and adds no server cost or new provider.
  - The output is rendered into the same `AVAudioEngine` as the mic (`write(_:toBufferCallback:)`), so
    voice processing can cancel echo later.
  - Server TTS can be considered later if the voice quality bothers people. If so, play local files
    rather than streamed URLs: a forum report says streamed `AVPlayer` audio was silent on some head
    units.
- **Barge-in (speaking over the answer to cut it off) is phase 2.** It needs
  `setVoiceProcessingEnabled(true)` on the engine's I/O nodes, and its interaction with the car's own
  echo cancellation over the CarPlay route is undocumented and varies between head units. The MVP
  has a "Parar" button and stops speaking when the button is tapped.
- **A request/response route instead of the WebSocket.** The CarPlay scene can be alive while the
  phone app is not, and the phone may be locked. A plain `URLSession` request is simpler and sturdier
  in Swift than porting the socket client. Token streaming does not help speech anyway: we speak
  whole sentences.

### 3.3 Confirmations by voice (security)

The rule: **a misheard word must never cause something that cannot be undone.** Speech recognition in
a car is noisy, passengers can speak, and "não aprova" can come out as "aprova". The table maps each
kind of chat card to what happens in the car:

| Card (today's class) | Today on the phone | In the car |
| --- | --- | --- |
| `read` actions | no card | allowed |
| `write` action card (no PIN today) | tap Aprovar | **allowed with a read-back.** The car speaks the server's `summary` ("Abrir aba no hulk para o TER-12. Confirma?"), the Voice control template shows **Confirmar** / **Cancelar**, and the person taps or says "confirmar". Silence or anything unclear counts as cancel. |
| `irreversible` action card (merge above the project's level, unknown tools, `automation_merge`) | PIN | **never from the car.** The car says "isso precisa do PIN no celular; deixei pendente". The card stays pending and expires as usual. |
| Standing grants (`approve_tab`, `approve_project*`, `approve_folder_always`, …) | PIN | **never from the car.** The car may say "Aprovar só desta vez?", which means approving only that one card, a `write`-class decision. |
| Tab question, `choice` (no PIN today) | tap an option | **allowed.** The car reads the question and up to 3 options. The answer comes from a button, or by voice as "opção um/dois/três" or the option's label; the car reads back the chosen option before sending. More than 3 options: "tem mais opções; responda no celular". |
| Tab question, `permission` | tap allow/deny | **allowed with a read-back**, the same as `write`. Only a one-time allow; never the "always" variants. |
| TER-1309 proposed reply (```` ```reply ````) | tap Enviar | **allowed, and a natural fit.** The car reads the proposed reply and shows **Enviar** / **Outra**; Enviar sends it with `reply_to_id`, exactly as the phone's card does. |

**Server enforcement.** These rules are enforced on the server, not trusted to the client. A decision
made with the car credential (below) on an irreversible card or a grant gets 403 `CAR_NOT_ALLOWED`,
even if a modified client sends it.

**Speaking a PIN aloud was rejected.** Passengers can hear it, and a spoken PIN cannot be kept off
any screen or log.

**A separate car credential.** Most people use CarPlay with the iPhone locked. Today the app's secrets
use `WHEN_UNLOCKED_THIS_DEVICE_ONLY` (`apps/mobile/src/services/vault.ts`), the session needs the PIN
or Face ID unlock, and the app relocks after 5 minutes. A CarPlay scene on a locked phone therefore
cannot reach the API with the current session, and loosening the main session's protection would
weaken the whole app. So:

- Turning the mode on (phone, unlocked, PIN) enrols a **car credential**, scoped to:
  - car turns;
  - `write`-class decisions;
  - tab answers.

  It cannot be used for anything else in the mobile API, for grants, or for irreversible decisions.
- The credential is stored with `AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY` and has its own key and DPoP
  proof. Whether the current device key from `@pagopa/io-react-native-crypto` can be read while the
  phone is locked is **not verified**. The Swift scene can create its own Secure Enclave key with
  `kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly`.
- It is listed in Ajustes › Dispositivos as "Modo carro (iPhone de …)" and can be revoked like any
  device. It expires when the device's session is revoked.
- The car credential has its own rate limits. Every decision it makes is recorded as
  `via: "car_voice"`, so the feed shows that an approval came from the car.

**What a passenger or a thief in the car can do:** read summaries of the person's work, and approve
`write` actions and tab answers with a read-back. That is the accepted risk of the mode, the same
risk as an unlocked phone on the seat. It is stated on the setup screen, which offers a "só leitura"
choice: car turns only, no decisions at all.

## 4. Building it on our stack

The app is Expo SDK 57, React Native 0.86.3, generated with prebuild (`/ios` is not committed). It has
one local Swift module (`modules/key-commands`) and one local config plugin. It has no deployment
target set and no `UIBackgroundModes`.

| Option | What | For | Against |
| --- | --- | --- | --- |
| **A1. React Native CarPlay library** | `@iternio/react-native-auto-play` (maintained; CarPlay and Android Auto; has a voice-input template and Expo instructions) | JS/TS UI, shares the app's stores | Needs **RN ≥ 0.88, the New Architecture and Xcode 27**: an SDK bump first. A forum report describes a crash when CarPlay starts before the phone app, which is a known React Native scene problem, and Apple DTS declines to help with React Native. How completely it covers the voice template is unverified. `react-native-carplay` (birkir) says "no Expo support"; the g4rb4g3 fork is archived; `@bradford-tech/expo-carplay` has no voice template. |
| **A2. Native Swift CarPlay scene** (recommended) | A local Expo module `modules/car-voice` plus a config plugin `plugins/with-carplay-voice` that adds the `CPTemplateApplicationSceneSessionRoleApplication` scene to `UIApplicationSceneManifest`, the entitlement, `NSSpeechRecognitionUsageDescription`, and the `audio` background mode if it is needed | No JS bridge in the car: it works when the phone app is not running and when the phone is locked. Small surface: one template, `URLSession`, `SpeechAnalyzer`, `AVSpeechSynthesizer`. No SDK bump. | Swift code outside the JS architecture, with its own tests (XCTest) and its own copy of a small HTTP+DPoP client. The scene manifest must coexist with Expo's `AppDelegate` lifecycle; SDK 58 moves Expo to scenes, which has to be checked when we upgrade. |
| A3. Phone-only "modo mãos-livres" (no CarPlay) | The same loop in the phone app, with audio over Bluetooth / the car route | No entitlement, ships quickly | The person has to unlock the phone and tap it while driving, which Apple's guidance and common sense rule out. **Not** a driving mode. It is useful only as a test bench for the server's voice turn (section 7, step 1), not as a feature. |

**Why A2.** The whole car experience is one template and one loop, and the hard parts are native
anyway: the audio session, speech, the Secure Enclave and lock state. A1 would make us depend on a
young library and an SDK upgrade, and leave us with a React Native lifecycle bug Apple will not help
with. We should revisit A1 if we ever want rich CarPlay UI. The voice category does not allow it
anyway.

**Native work, all inside the new module and plugin:**

- the scene delegate;
- the Voice control template with its states (listening, thinking, speaking, idle) and 2 buttons;
- an earcon player;
- the audio session lifecycle;
- `SpeechAnalyzer` with asset download through `AssetInventory`, shown on the phone at setup and
  falling back to Whisper;
- `AVSpeechSynthesizer`;
- the car credential: Secure Enclave key, DPoP proof, Keychain;
- the `car/turns` client;
- iOS 26.4 availability gates, so older iOS versions simply have no CarPlay scene.

The setup screen on the phone stays in React Native (`features/car-voice/`, behind `useFeatureFlag`),
with copy through `t()`. The few strings the scene owns ("Toque para falar", the "set up on the
phone" line) come from the server or ship in the module's `Localizable.strings` for pt-BR, en and es.

**Release rules.** Adding a native module, a config plugin and an entitlement means bumping
`expo.version` and shipping a new store build (CLAUDE.md "Mobile OTA updates"). OTA updates of the
current version cannot carry any of it. EAS needs a provisioning profile that includes the CarPlay
entitlement. The Guide asks for manual signing in Xcode; with EAS this means a profile from the
Apple account that holds the managed capability.

## 5. Option B: Siri and App Intents without a CarPlay app

This option uses `expo-app-intents` (Expo, inline Swift intents) to offer 1 to 3 App Shortcuts:

- "O que está pendente no termhub?", which answers with a spoken `IntentDialog`;
- "Pergunta pro termhub …", which sends a free-text parameter to the chat and speaks the answer;
- possibly "Responder a pergunta da aba", which reads the oldest tab question and asks for the option
  with `requestValue`.

**Limits:**
- Every exchange is one question and one answer; a follow-up needs a new invocation.
- Expect Siri to give `perform()` roughly 10 s before it complains (unverified; Expo's
  `runBackgroundTask` defaults to 30 s). The concierge often takes longer, so the shortcut would say
  "mandei; respondo quando você abrir o app", which is weak.
- Apple does **not** document whether App Shortcuts run through Siri while in CarPlay. One forum
  report says Siri will not open apps without CarPlay support while driving, and Apple engineers
  point CarPlay apps at Voice Control instead.
- With `authenticationPolicy` `.alwaysAllowed`, the same car-credential limits from section 3.3
  apply. Siri's `requestConfirmation` is fine for `write`; irreversible actions stay off.
- From iOS 27, "Siri AI" may not display the `IntentDialog` we return.

**Verdict.** It is not a substitute for the CarPlay app, but it is a cheap add-on (about 4 to 6 days)
once the server's voice turn and the car credential exist. Do it after A2, and only if a real-car test
shows it works in CarPlay.

## 6. Risks

| # | Risk | Likelihood / impact | Mitigation |
| --- | --- | --- | --- |
| R1 | **Apple denies or delays the entitlement.** termhub is a developer tool, not a general assistant, and acting on remote systems ("approve", "answer the tab") goes beyond what Apple's examples show. | medium / blocks everything | Request it first, before any code. Describe the app as "a voice assistant for your coding agents: ask what they are doing, hear summaries, answer their questions". Ship a voice-first MVP with **no** text answers. If it is denied, fall back to option B only. |
| R2 | **App Review rejects the build** (not voice-first, shows text, needs the phone) | medium / delays | Follow section 2 to the letter. The "set it up on the phone" line is the only phone reference, and it is spoken. Test with the CarPlay Simulator (Xcode 27 Device Hub) and in a real car before submitting. |
| R3 | **A misheard order causes damage** | low / high | Section 3.3: irreversible actions and grants never from the car (enforced by the server), read-back plus explicit confirm for `write`, silence = cancel, `via: car_voice` in the feed. |
| R4 | **The CarPlay icon appears for every user** once the entitlement is in an App Store build (no per-person hiding) | certain / low | Ship the scene only once it is ready, and beta-test it through TestFlight builds. Before setup, the icon speaks one line ("Ative o modo carro no app do termhub no celular"). We need to confirm with App Review that this line is acceptable; otherwise the voice turn works read-only without setup, using the device's existing enrolment once the phone has been unlocked. |
| R5 | **A locked phone can't reach the API** | certain without work / blocks | The car credential stored `AFTER_FIRST_UNLOCK` (section 3.3). Verify on the device during step 2 of the plan. |
| R6 | **Latency.** The concierge takes 10–40 s on many questions, and silence in a car feels broken. | high / medium | Earcons, a spoken "um momento, estou olhando as abas" after 5 s, a 45 s cap with "te aviso depois". On-device speech-to-text removes the Whisper queue from the path. |
| R7 | **Audio quirks across head units** (silent playback, echo, route changes when a call comes in) | medium / medium | Local playback only, no barge-in in the MVP, handle `AVAudioSession` interruptions and route changes, and test in at least 2 cars and the CarPlay Simulator. |
| R8 | **Expo SDK 58 scene lifecycle** breaks the scene manifest the plugin writes | medium / medium | Keep the plugin small and covered by a prebuild snapshot test. Re-check it in the SDK 58 upgrade card. |
| R9 | **Privacy of spoken answers.** Answers can read out private code or customer names to passengers. | medium / medium | The voice context line asks for summaries without identifiers or secrets. A setup toggle "não ler nomes de clientes/tickets" is a candidate for later. |

## 7. Plan and estimate

One person, with days counted as working days. Everything sits behind the `car_voice` flag (server
`isEnabled`, mobile `useFeatureFlag`). Each step is one PR.

| Step | Work | Days |
| --- | --- | --- |
| 0 | **Request the entitlement** (developer.apple.com/contact/carplay, voice-based conversational). It must come from the Apple developer account that publishes `dev.termhub.app`. The lead time runs in parallel with the other steps. | 0.5 + wait |
| 1 | **Server voice turn.** `POST /api/m/v1/car/turns` (zod, scoped, rate limit). It adds the voice context line, waits for `run_finished` with a cap, sanitises the speech text, and returns spoken choices built from pending cards and reply fences, plus the pending summary. Includes copy in pt-BR/en/es and tests. Also a throwaway A3 screen in the app to try it out. | 3–4 |
| 2 | **Car credential.** Enrolment from the phone (PIN) and a car scope on the server. Grants and irreversible decisions are refused (403 `CAR_NOT_ALLOWED`), decisions record `via: car_voice`, and the credential is listed and revocable in Dispositivos. Includes tests, and a check that the credential can be read with the phone locked. | 3–4 |
| 3 | **Native module and plugin.** `modules/car-voice` (scene, Voice control template, audio session, `SpeechAnalyzer` with Whisper fallback, `AVSpeechSynthesizer`, earcons, `URLSession` + DPoP) and `plugins/with-carplay-voice`. Bump `expo.version`, add the provisioning profile in EAS, and ship a TestFlight build. | 6–9 |
| 4 | **Confirmations by voice.** Read-back and confirm for `write`, tab question choices and permissions, TER-1309 reply cards, and "only from the phone" for irreversible actions and grants. | 3–4 |
| 5 | **Real-car tests and App Store submission.** At least 2 head units plus the CarPlay Simulator; fixes; review answers. | 2–3 + review |
| — | **Total** | **17.5–24.5 days** plus Apple's wait |
| later | Barge-in (voice processing); option B App Shortcuts; server TTS if the device voices are not good enough | 2–3; 4–6; 2–3 |

**Prerequisites and decisions for Pedro:**

1. **Request the entitlement now?** This is the only external dependency, and it needs the Apple
   account that publishes the app.
2. **Accept the car-credential model** (a passenger can approve `write` actions with a read-back), or
   start with "só leitura" (questions only, no decisions in the car).
3. **The icon is visible to every iOS user** once the entitlement ships in an App Store build (R4).

## 8. Answers to the card's questions

- **Category and entitlement.** Voice-based conversational (`carplay-voice-based-conversation`, iOS
  26.4+), not Communication, Audio or Driving task. The chance of approval is reasonable: there is
  precedent from ChatGPT and Claude, and Apple created the category for assistants. The open point is
  that termhub acts on remote systems (R1).
- **Voice flow.**
  - Speech-to-text runs on the device (`SpeechAnalyzer`), with the existing server Whisper as a
    fallback.
  - The answer goes through a server voice turn that asks for a short spoken reply.
  - It is spoken with `AVSpeechSynthesizer`.
  - Barge-in is possible with `setVoiceProcessingEnabled`. It is left out of the MVP because of how
    head units vary.
- **Siri without a CarPlay app.** It handles one-shot questions only, with a ~10 s budget, and
  support in CarPlay is undocumented. It is an add-on, not the solution (section 5).
- **Confirmations.**
  - `write` actions and tab answers: read-back plus explicit confirmation.
  - Irreversible actions and grants: never from the car, enforced by the server, using a separate car
    credential.
  - TER-1308: an on-device transcript is sent as text, which already counts as the person's own words.
  - TER-1309: reply cards map one-to-one onto the template's 2 buttons.
- **Templates.** Voice control (main), plus Alert or Action sheet when needed. Depth is at most 3,
  answers carry no text, and buttons are at most 2 plus the navigation bar.
- **React Native / Expo.** A native Swift module plus a config plugin, with no React Native CarPlay
  library and no SDK bump. A new store build is needed (`expo.version` bump). About 4 weeks in total
  (section 7).

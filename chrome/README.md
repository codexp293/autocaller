# Speaking Frog for Chrome

This folder is the source of the Chrome release package and is laid out exactly like it. Users start with **START HERE.txt**. Build the zip from the project root with `npm run package:chrome` (output in `dist/`).

Chrome derives the extension ID from the folder it is loaded from. Load and install from the extracted release package, not from this source folder, so that your installation and its call history keep their ID.

## One call at a time (2.0.9.11)

Frog runs one call: one ChatGPT panel linked to one Begun meeting. Speech goes out through VB-CABLE only (**Speak through** CABLE Input, meeting microphone **CABLE Output**). Voicemeeter Banana, call numbers and the B1/B2 routes were removed.

Run **Install Speaking Frog.bat** once to update the Windows helper. In ChatGPT click Frog and click **Connect Begun**. In the Begun profile click Frog on the meeting tab and click **Connect to ChatGPT**, or open the local page (see **Separate profiles.txt**). Verify the title and microphone before clicking **Start listening** in the chat panel.

Keep both panels open. The helper links them through a local Windows named pipe. A second ChatGPT panel or a second meeting is refused while a call is linked. The helper reserves VB-CABLE until pause or disconnect, so a second Frog session cannot play into the same cable. Begun tab audio stays in its profile for recognition. Chrome may process speech online. Get consent before transcription.

### Earlier single-call workflow (2.0.9.6)

**Upgrading from 2.0.9.5** — Close Frog after the call. Update the existing extension folder in place to retain the extension ID and local history. Run **Install Speaking Frog Audio.cmd** again on each Windows computer to update the helper. Reload the extension and refresh ChatGPT. Leave the Windows default devices unchanged.

**Speak through** lists active VB-Audio Virtual Cable playback devices, including numbered driver names. Frog remembers your selection. If it is unavailable, Frog prefers **CABLE Input**, then **Speakers** on that driver, then **CABLE In 16 Ch**. A generic speaker or headphone cannot serve as the speech output. To check the installed driver without playing audio, run the registered helper with `--probe` followed by the full quoted playback name.

Allow Speaking Frog to access `https://chatgpt.com` when Chrome prompts. If the caller shows **Check tab**, click the frog again on the same conversation to retry.

Load **frog-caller-chrome** with **Load unpacked** in the ChatGPT profile. Run **Install Speaking Frog Audio.cmd** once from the package folder with Node.js 22+ and Windows .NET Framework 4.x installed. The installer builds a playback helper in the current user's LocalAppData and registers it under HKCU for the extension ID derived from this folder. Repeat installation if you move the folder. Reload Speaking Frog in chrome://extensions and refresh ChatGPT after updates.

Open the meeting normally in any Chrome profile on this machine. No receiver extension or special launcher is required. Chrome starts the helper for playback and closes it when the caller stops. Only reply audio and device labels go to the helper during calls. It has no network listener and saves no audio. The Chrome audio graph is silent. Windows plays both the cable signal and optional headphone copy. If Windows cannot open the cable, playback stops.

1. In an existing chat at chatgpt.com, select Instant, prepare your prompt and materials, and leave the message box empty. Click **Open Speaking Frog Caller** on the Chrome toolbar. Keep that conversation dedicated to this session.
2. Click **Allow audio & refresh**. The device check opens and immediately releases the microphone. Choose the VB-CABLE endpoint under **Speak through**. Set the meeting app's microphone to CABLE Output and its speaker to headphones. **Test output** plays a short tone into the selected device. Test before joining a call.
3. For calls in another profile, click **Start listening**, select Entire Screen and enable system audio. Chrome requests screen access for this route. Video is disabled and is never transmitted by the extension. System audio can include unrelated sounds. A separate microphone or second virtual cable is also supported as a listening input.
4. Allow participants to opt in before using automatic transcription and synthetic speech. Chrome speech recognition can process audio online. After three seconds of silence by default, each finalized question goes into the current ChatGPT conversation. The extension waits for the completed answer, activates Read aloud, routes tab audio to the selected device and resumes listening after about two seconds of silence. Speech arriving during generation or playback is ignored.
5. Chrome defaults to Entire Screen when supported. Confirm the first share with system audio enabled. **Pause listening** disables shared audio and video while keeping the share open. **Resume listening** reuses the same share. Click **End sharing** to release it, or use Chrome's Stop sharing control. A new share always requires confirmation. For a microphone input use **Stop call**. These controls do not hang up the meeting. Close the caller before changing ChatGPT conversations.

No paid API key is used. ChatGPT account limits, Chrome speech service availability, site control changes and network delays can affect calls. This is turn-based and does not support speaking over a reply. If the website is busy or contains a draft, clear the issue and reopen the extension. Build the local test helper from the project root with `npm run build:audio` and run `node --test tests/standalone-caller.test.js tests/native-audio.test.js`.

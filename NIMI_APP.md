# Nimi Avatar

Open Nimi Avatar, choose a partner and confirm **在这里显示**. You can also bring a partner here from Nimi Home or Zhiyu. To preview a local file, choose **预览文件** and use the back arrow to return to the partner list.

When previewing a local VRM 1.0 body, choose **加动作** to add a matching VRMA or **换动作** to try a different take. Check the motion and body names at the top. If a motion is incompatible, the previous preview remains available. This only changes the local preview.

Drag the character to move the window. Click it or focus it and press Enter to chat. The captions follow the current turn or the reply being read. **最近对话** shows earlier turns, including interruptions. Press Escape or the down arrow to fold the conversation without losing your draft.

Right-click the character or press Command+, (Ctrl+, on Windows) to open the separate controls window. Drag the title to reposition it. Escape or the close button closes the controls and keeps your conversation in place. Switch partners, resize, pin, move to the next screen or mute this window. Asking a partner to stay quiet applies across apps. Hiding stops recording and playback. Stop displaying the partner to return to your partner list. If the display ends elsewhere while the character is idle, the window tucks away. The Nimi Avatar menu bar or tray icon can bring the character back and open the controls or Nimi Center.

Type a message or choose Record, then finish to transcribe and send. Cancel discards unfinished input. If your microphone disconnects while recording, the app discards that recording and keeps your text draft. To transcribe a recording up to 6 MiB, choose 转写录音文件 in the chat toolbar. Review the draft and send it when ready. Speech, transcription and AI replies can use cloud services and incur charges. An explicit read-aloud request applies only to this window. If the partner is busy or has no model configured, your message stays editable. A refused voice transcript is appended to any existing draft. Review all the text before sending. If delivery is uncertain, check the receipt before continuing the original request.

## Voice calls

In Nimi Home, open the partner’s model settings and choose a real-time voice model that supports manual turn control. Models that only support continuous conversation cannot start a partner call. Microphone access is requested after the call opens. If the model is incompatible, your draft stays in the composer and you can keep typing.

Choose no limit, 10 seconds or 45 seconds for this call. Confirm to connect. Audio capture and streaming begin when the call opens. Choose **说完提交** to submit your turn. After the reply finishes or you interrupt it, choose **开始说话** to start another turn. Once generation finishes, **停止播放** stops the remaining audio.

Reply text may arrive before the audio. Scroll through long replies or use **回到开头** and **查看最新** to jump to the start or end. Playback can continue after generation finishes.

The timer starts at confirmation and includes connection time. The app hangs up at the limit without submitting unfinished speech. The next call defaults to no limit. If the service has not confirmed closure, retry closing the call or stop the app in Home. The provider determines actual charges.

## Your files and privacy

**Save a separate copy of any unsent text before uninstalling.** You can resume a draft only with the same account and partner under the original app registration. If you reinstall and register again, the new installation won’t automatically restore drafts or send pending messages on your behalf. Your conversation history and selected work remain in Nimi Runtime.

Nimi manages this app’s private storage for drafts and pending message receipts. The app reads model and audio bytes for the selected display. Revoking access stops future reads. A recipient can already have received those bytes.

Home and local preview open one VRM body, optionally with its matching LINEAR listening VRMA, or a layered GLB with a Listening motion. On VRM bodies with lip sync, the mouth follows speech during playback. When speech ends or you interrupt it, the mouth returns to the current pose. Expressions such as a smile pause during speech if the model cannot separate them from the mouth.

Layered GLB characters can breathe or blink between gestures with one `Idle` animation. Use a LINEAR morph loop that returns to its starting pose and leaves the speech controls unchanged. If the last sample stops one frame short, Avatar can complete the loop at playback when the timing and motion allow it. The file stays unchanged. In local preview, choose **倾听** to play the listening gesture from its original starting pose.

GLB characters can follow speech with a working `jawOpen` shape and an optional `mouthClose` shape for the lips. Without usable mouth controls they retain their original animation. Preview does not change a partner's saved work. Live2D is not included. Window controls are currently in Chinese.

If no partner appears, check the connection in Nimi Center and select your partner again. Check microphone permissions in system settings. For help, see [Nimi Avatar issues](https://github.com/nimiplatform/nimiapp-avatar/issues).

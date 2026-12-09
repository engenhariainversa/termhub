import * as DocumentPicker from 'expo-document-picker';
import * as ImagePicker from 'expo-image-picker';
import { useEffect, useState } from 'react';
import { Text, View } from 'react-native';
import { CHAT_MSG } from '@/features/chat/model/messages';
import type { PickedFile } from '@/features/chat/viewmodel/attachments';
import { useRecorder } from '@/features/chat/viewmodel/use-voice';
import { useTranslation } from '@/i18n';
import { ActionSheet, ActionSheetItem, AppText, Button, Sheet } from '@/ui';

const stamp = () => new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-');

const asPicked = (a: ImagePicker.ImagePickerAsset): PickedFile => ({
  uri: a.uri,
  name: a.fileName ?? `${a.type === 'video' ? 'video' : 'foto'}-${stamp()}.${a.type === 'video' ? 'mp4' : 'jpg'}`,
  mime: a.mimeType ?? (a.type === 'video' ? 'video/mp4' : 'image/jpeg'),
  bytes: a.fileSize ?? null,
});

const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;

/**
 * Records an audio clip for a ticket (TER-1281) over the chat's microphone (`useRecorder`, `expo-audio`): start,
 * stop to attach it, or cancel. The clip is attached as is: unlike the chat's dictation it is not transcribed.
 */
function AudioRecorderSheet({ open, onClose, onRecorded }: { open: boolean; onClose(): void; onRecorded(file: PickedFile): void }) {
  const { t } = useTranslation();
  const recorder = useRecorder();
  const recording = recorder.state === 'recording';

  // Leaving the sheet some other way (back on Android) never leaves the microphone open.
  useEffect(() => {
    if (!open) recorder.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const cancel = () => {
    recorder.cancel();
    onClose();
  };
  const stop = async () => {
    const clip = await recorder.stop();
    if (clip) onRecorded({ uri: clip.uri, name: `audio-${stamp()}.m4a`, mime: clip.mime, bytes: null });
    onClose();
  };

  return (
    <Sheet open={open} onClose={cancel} title={t('Gravar áudio')}>
      <View className="items-center gap-4 py-2">
        <AppText className="text-4xl font-semibold" accessibilityLiveRegion="polite">
          {clock(recorder.seconds)}
        </AppText>
        {recorder.error ? <Text className="text-sm text-app-danger">{recorder.error}</Text> : null}
        {recording ? (
          <Button label={t('Parar e anexar')} onPress={() => void stop()} />
        ) : (
          <Button label={t('Começar a gravar')} onPress={() => void recorder.start().catch(() => undefined)} />
        )}
        <Button label={t('Cancelar')} variant="ghost" onPress={cancel} />
      </View>
    </Sheet>
  );
}

/**
 * The ways a ticket takes attachments on the phone (TER-1281): the gallery (photos and videos), the camera (a
 * photo or a video), an audio recording and the file picker. `room` is how many more files the ticket takes.
 */
export function SupportAttachmentMenu({ open, room, onClose, onPicked }: { open: boolean; room: number; onClose(): void; onPicked(files: PickedFile[]): void }) {
  const { t } = useTranslation();
  const [error, setError] = useState<string | null>(null);
  const [recording, setRecording] = useState(false);
  /** The recorder opens once the menu left the screen: two sheets on top of each other fight on iOS. */
  const [recordNext, setRecordNext] = useState(false);

  const close = () => {
    setError(null);
    onClose();
  };

  const pickMedia = async () => {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return setError(CHAT_MSG.attachmentGalleryDenied);
    const res = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 0.8, allowsMultipleSelection: true, selectionLimit: room, exif: false });
    if (res.canceled) return;
    onPicked(res.assets.map(asPicked));
    close();
  };

  const shoot = async (kind: 'images' | 'videos') => {
    const permission = await ImagePicker.requestCameraPermissionsAsync();
    if (!permission.granted) return setError(CHAT_MSG.attachmentCameraDenied);
    try {
      const res = await ImagePicker.launchCameraAsync({ mediaTypes: [kind], quality: 0.8, exif: false, ...(kind === 'videos' ? { videoMaxDuration: 300 } : {}) });
      if (res.canceled) return;
      onPicked(res.assets.slice(0, room).map(asPicked));
      close();
    } catch {
      // A device with no camera (the simulator) throws instead of opening it.
      setError(CHAT_MSG.attachmentCameraFailed);
    }
  };

  const pickFile = async () => {
    const res = await DocumentPicker.getDocumentAsync({ multiple: true, copyToCacheDirectory: true });
    if (res.canceled) return;
    onPicked(res.assets.slice(0, room).map((a) => ({ uri: a.uri, name: a.name, mime: a.mimeType ?? 'application/octet-stream', bytes: a.size ?? null })));
    close();
  };

  const recordAudio = () => {
    setRecordNext(true);
    close();
  };
  const hidden = () => {
    if (!recordNext) return;
    setRecordNext(false);
    setRecording(true);
  };

  return (
    <>
      <ActionSheet open={open} onCancel={close} onHidden={hidden}>
        <ActionSheetItem icon={{ ios: 'photo.on.rectangle', android: 'photo_library' }} label={t('Foto ou vídeo')} onPress={() => void pickMedia()} />
        <ActionSheetItem icon={{ ios: 'camera', android: 'photo_camera' }} label={t('Tirar foto')} onPress={() => void shoot('images')} />
        <ActionSheetItem icon={{ ios: 'video', android: 'videocam' }} label={t('Gravar vídeo')} onPress={() => void shoot('videos')} />
        <ActionSheetItem icon={{ ios: 'mic', android: 'mic' }} label={t('Gravar áudio')} onPress={recordAudio} />
        <ActionSheetItem icon={{ ios: 'doc', android: 'description' }} label={t('Arquivo')} onPress={() => void pickFile()} />
        {error ? <Text className="px-3 py-2 text-sm text-app-danger">{error}</Text> : null}
      </ActionSheet>
      <AudioRecorderSheet open={recording} onClose={() => setRecording(false)} onRecorded={(f) => onPicked([f])} />
    </>
  );
}

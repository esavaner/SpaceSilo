import { useEffect, useEffectEvent, useState } from 'react';
import { useTranslation } from 'react-i18next';
import styled from 'styled-components/native';
import { Text, theme, useModal } from '@repo/shared/native';
import { toast } from '@/lib/toast';
import { destinations, type PaneTargets } from '@/hooks/file-drag';
import type { useFileList } from '@/hooks/useFileList';
import { useFileUpload } from '@/providers/FileUploadProvider';
import { UploadPickerModal } from './modals/UploadPicker.modal';

const Highlight = styled.View`
  position: absolute;
  inset: 0;
  align-items: center;
  justify-content: center;
  border: ${theme.borderWeight[50]} dashed ${theme.colors.primary.default};
  border-radius: ${theme.radius[150]};
  z-index: ${theme.zIndex.raised};
`;

const Notice = styled.View`
  max-width: 90%;
  padding: ${theme.spacing[300]} ${theme.spacing[400]};
  border-radius: ${theme.radius[200]};
  background-color: ${theme.colors.surface.default};
`;

export function FilePaneUpload({ pane, list }: { pane: PaneTargets; list: ReturnType<typeof useFileList> }) {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const { startUploads } = useFileUpload();
  const [active, setActive] = useState(false);
  const targets = destinations(list, list.folder).filter((target) => target.writable);
  const allowed = targets.length > 0;
  const upload = useEffectEvent((data: DataTransfer) => {
    const files = Array.from(data.files);
    if (!files.length || !allowed) return;
    if (Array.from(data.items).some((item) => item.webkitGetAsEntry?.()?.isDirectory)) {
      toast.error('uploadSelectionInvalid', t('files.upload.filesOnly'));
      return;
    }
    const { serverId, shelfId, path } = targets[0];
    if (targets.length === 1) {
      startUploads(files, { kind: 'file', serverId, shelfId, path });
    } else {
      openModal(
        <UploadPickerModal kind="file" initialFiles={files} initialServerId={serverId} initialShelfId={shelfId} />
      );
    }
  });

  useEffect(() => {
    const element = pane.container.current;
    if (!(element instanceof HTMLElement)) return;
    const controller = new AbortController();
    const options = { signal: controller.signal };
    const clear = () => setActive(false);
    const hover = (event: DragEvent) => {
      if (!event.dataTransfer?.types.includes('Files')) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = allowed ? 'copy' : 'none';
      setActive(true);
    };
    element.addEventListener('dragenter', hover, options);
    element.addEventListener('dragover', hover, options);
    element.addEventListener(
      'dragleave',
      (event) => {
        if (!(event.relatedTarget instanceof Node && element.contains(event.relatedTarget))) clear();
      },
      options
    );
    element.addEventListener(
      'drop',
      (event) => {
        clear();
        if (!event.dataTransfer?.types.includes('Files')) return;
        event.preventDefault();
        upload(event.dataTransfer);
      },
      options
    );
    window.addEventListener('blur', clear, options);
    return () => controller.abort();
  }, [pane, allowed]);

  if (!active) return null;
  const target = targets.length === 1 ? targets[0] : undefined;
  return (
    <Highlight pointerEvents="none">
      <Notice>
        <Text center>{t(allowed ? 'files.upload.drop' : 'files.noWritableDestination')}</Text>
        {target && (
          <Text.S center numberOfLines={1}>
            {target.label} /{target.path}
          </Text.S>
        )}
      </Notice>
    </Highlight>
  );
}

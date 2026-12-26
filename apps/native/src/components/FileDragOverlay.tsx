import { useImperativeHandle, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { StyleSheet, View, type ViewInstance } from 'react-native';
import styled from 'styled-components/native';
import { Text, theme, useModal, useThemeColors } from '@repo/shared/native';
import { toast } from '@/lib/toast';
import type { FileDrag, Preview } from '@/hooks/file-drag';
import { useFileTransfer } from '@/hooks/useFileTransfer';
import { crossesShelves } from '@/utils/shelf-transfers';
import { FileMoveCopyModal } from './modals/FileMoveCopy.modal';

const Outline = styled.View`
  position: absolute;
  border-width: ${theme.borderWeight[50]};
  border-radius: ${theme.radius[150]};
`;

const Badge = styled(Outline)`
  background-color: ${theme.colors.surface.default};
  padding: ${theme.spacing[200]} ${theme.spacing[300]};
`;

// Keep pointer updates local to the overlay, outside both clipped panes.
export function FileDragOverlay({ drag }: { drag: FileDrag }) {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const { transfer, prompt } = useFileTransfer();
  const colors = useThemeColors();
  const root = useRef<ViewInstance>(null);
  const [preview, setPreview] = useState<Preview & { rect: ReturnType<ViewInstance['getBoundingClientRect']> }>();
  useImperativeHandle(drag.overlay, () => ({
    show: (next) => {
      const rect = root.current?.getBoundingClientRect();
      setPreview(next && rect ? { ...next, rect } : undefined);
    },
    drop: ({ items, targets, onSuccess }) => {
      if (transfer.isPending) return toast.info('transferBusy', t('files.moving'));
      const [target] = targets;
      if (targets.length === 1 && !crossesShelves(items, target)) {
        transfer.mutate({ action: 'move', items, target, onSuccess });
      } else {
        openModal(<FileMoveCopyModal selectedItems={items} dropTargets={targets} onSuccess={onSuccess} />);
      }
    },
    reject: (key) => toast.error('transferRejected', t(key)),
  }));
  const { bounds, problem, rect } = preview ?? {};
  const borderColor = problem ? colors.error.default : colors.primary.default;
  const x = preview && rect ? preview.x - rect.left : 0;
  const y = preview && rect ? preview.y - rect.top : 0;
  const width = rect?.width ?? 0;
  const maxWidth = Math.min(problem ? 240 : 120, width - 8);
  const inset = Math.max(4, Math.min(x + 8, width - x + 8, width - maxWidth - 4));
  if (prompt) return prompt;

  return (
    <View pointerEvents="none" style={StyleSheet.absoluteFill} ref={root} collapsable={false}>
      {preview && rect && (
        <>
          {bounds && (
            <Outline
              style={{
                borderColor,
                top: bounds.top - rect.top,
                left: bounds.left - rect.left,
                width: bounds.right - bounds.left,
                height: bounds.bottom - bounds.top,
              }}
            />
          )}
          <Badge
            style={{
              borderColor,
              maxWidth,
              ...(x < width / 2 ? { left: inset } : { right: inset }),
              ...(y < 110 ? { top: Math.max(0, y + 8) } : { bottom: Math.max(0, rect.height - y + 8) }),
            }}
          >
            <Text>
              {preview.count} {t('count.item', { count: preview.count })}
            </Text>
            {problem && <Text.S color={borderColor}>{t(problem)}</Text.S>}
          </Badge>
        </>
      )}
    </View>
  );
}

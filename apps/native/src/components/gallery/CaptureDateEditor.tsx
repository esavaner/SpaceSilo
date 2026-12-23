import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input, InputInfo, Modal, ModalButtons, useModal } from '@repo/shared/native';
import { captureOffsetMinutes, formatCaptureDate, parseCaptureDate } from '../../utils/capture-date';
import { CompactStack, WrappingRow, SecondaryText } from '../layout';

export type CaptureDateChange = { capturedAt: string } | { offsetMinutes: number };
type Props = {
  initialDate?: Date | string;
  onSave: (change: CaptureDateChange) => void;
};

export function CaptureDateEditor({
  initialDate,
  onSave,
  onCancel,
  pending,
  modalTitle,
}: Props & { onCancel: () => void; pending?: boolean; modalTitle?: string }) {
  const { t } = useTranslation();
  const [date, setDate] = useState(() => (initialDate ? formatCaptureDate(initialDate) : ''));
  const [earlier, setEarlier] = useState(false);
  const [offset, setOffset] = useState({ days: '', hours: '', minutes: '' });
  const [submitted, setSubmitted] = useState(false);
  const capturedAt = initialDate ? parseCaptureDate(date) : null;
  const offsetMinutes = captureOffsetMinutes(offset.days, offset.hours, offset.minutes, earlier);

  const save = () => {
    setSubmitted(true);
    if (initialDate) {
      if (capturedAt) onSave({ capturedAt });
    } else if (offsetMinutes) onSave({ offsetMinutes });
  };

  const fields = (
    <CompactStack>
      {initialDate ? (
        <Input
          label={t('gallery.capture.local')}
          value={date}
          onChangeText={setDate}
          info={t('gallery.capture.format')}
          error={submitted && !capturedAt ? t('gallery.capture.invalid') : undefined}
          disabled={pending}
          autoCorrect={false}
          onSubmitEditing={save}
        />
      ) : (
        <>
          <WrappingRow>
            <Button
              style={{ flexGrow: 1 }}
              variant={earlier ? 'primary' : 'secondary'}
              accessibilityState={{ selected: earlier }}
              onPress={() => setEarlier(true)}
            >
              {t('gallery.capture.earlier')}
            </Button>
            <Button
              style={{ flexGrow: 1 }}
              variant={!earlier ? 'primary' : 'secondary'}
              accessibilityState={{ selected: !earlier }}
              onPress={() => setEarlier(false)}
            >
              {t('gallery.capture.later')}
            </Button>
          </WrappingRow>
          <WrappingRow>
            {(['days', 'hours', 'minutes'] as const).map((unit) => (
              <Input
                key={unit}
                wrapperStyle={{ flexGrow: 1, flexBasis: 80 }}
                keyboardType="number-pad"
                label={t(`gallery.capture.${unit}`)}
                placeholder="0"
                value={offset[unit]}
                onChangeText={(value) => setOffset((current) => ({ ...current, [unit]: value }))}
              />
            ))}
          </WrappingRow>
          {submitted && !offsetMinutes && <InputInfo error>{t('gallery.capture.invalidOffset')}</InputInfo>}
        </>
      )}
      <SecondaryText>{t('gallery.capture.help')}</SecondaryText>
    </CompactStack>
  );
  const actions = (
    <ModalButtons>
      <Button variant="secondary" onPress={onCancel} disabled={pending}>
        {t('cancel')}
      </Button>
      <Button onPress={save} loading={pending}>
        {t('save')}
      </Button>
    </ModalButtons>
  );
  return modalTitle ? (
    <Modal closeLabel={t('close')} title={modalTitle}>
      {fields}
      {actions}
    </Modal>
  ) : (
    <CompactStack>
      {fields}
      {actions}
    </CompactStack>
  );
}

export function CaptureDateModal({ initialDate, count, onSave }: Props & { count: number }) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const title = initialDate ? t('gallery.capture.edit') : t('gallery.capture.shift', { count });
  return (
    <CaptureDateEditor
      modalTitle={title}
      initialDate={initialDate}
      onCancel={closeModal}
      onSave={(change) => {
        onSave(change);
        closeModal();
      }}
    />
  );
}

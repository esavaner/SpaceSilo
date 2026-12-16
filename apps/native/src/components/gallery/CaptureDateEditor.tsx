import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input, InputInfo, Modal, ModalButtons, ModalTitle, useModal } from '@repo/shared/native';
import { captureOffsetMinutes, formatCaptureDate, parseCaptureDate } from '../../utils/capture-date';
import { CompactStack, Row, SecondaryText } from '../layout';

type Change = { capturedAt: string } | { offsetMinutes: number };
type Props = {
  initialDate?: Date | string;
  onSave: (change: Change) => void;
};

export function CaptureDateEditor({
  initialDate,
  onSave,
  onCancel,
  pending,
}: Props & { onCancel: () => void; pending?: boolean }) {
  const { t } = useTranslation();
  const [date, setDate] = useState(() => (initialDate ? formatCaptureDate(initialDate) : ''));
  const [earlier, setEarlier] = useState(false);
  const [days, setDays] = useState('');
  const [hours, setHours] = useState('');
  const [minutes, setMinutes] = useState('');
  const [submitted, setSubmitted] = useState(false);
  const capturedAt = initialDate ? parseCaptureDate(date) : null;
  const offsetMinutes = captureOffsetMinutes(days, hours, minutes, earlier);

  const save = () => {
    setSubmitted(true);
    if (initialDate) {
      if (capturedAt) onSave({ capturedAt });
    } else if (offsetMinutes) onSave({ offsetMinutes });
  };

  return (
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
          <Row>
            <Button
              variant={earlier ? 'primary' : 'secondary'}
              accessibilityState={{ selected: earlier }}
              onPress={() => setEarlier(true)}
            >
              {t('gallery.capture.earlier')}
            </Button>
            <Button
              variant={!earlier ? 'primary' : 'secondary'}
              accessibilityState={{ selected: !earlier }}
              onPress={() => setEarlier(false)}
            >
              {t('gallery.capture.later')}
            </Button>
          </Row>
          <Row>
            <Input
              wrapperStyle={{ flex: 1 }}
              keyboardType="number-pad"
              label={t('gallery.capture.days')}
              placeholder="0"
              value={days}
              onChangeText={setDays}
            />
            <Input
              wrapperStyle={{ flex: 1 }}
              keyboardType="number-pad"
              label={t('gallery.capture.hours')}
              placeholder="0"
              value={hours}
              onChangeText={setHours}
            />
            <Input
              wrapperStyle={{ flex: 1 }}
              keyboardType="number-pad"
              label={t('gallery.capture.minutes')}
              placeholder="0"
              value={minutes}
              onChangeText={setMinutes}
            />
          </Row>
          {submitted && !offsetMinutes && <InputInfo error>{t('gallery.capture.invalidOffset')}</InputInfo>}
        </>
      )}
      <SecondaryText>{t('gallery.capture.help')}</SecondaryText>
      <ModalButtons>
        <Button variant="secondary" onPress={onCancel} disabled={pending}>
          {t('cancel')}
        </Button>
        <Button onPress={save} loading={pending}>
          {t('save')}
        </Button>
      </ModalButtons>
    </CompactStack>
  );
}

export function CaptureDateModal({ initialDate, count, onSave }: Props & { count: number }) {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const title = initialDate ? t('gallery.capture.edit') : t('gallery.capture.shift', { count });
  return (
    <Modal closeLabel={t('close')} accessibilityLabel={title}>
      <ModalTitle>{title}</ModalTitle>
      <CaptureDateEditor
        initialDate={initialDate}
        onCancel={closeModal}
        onSave={(change) => {
          onSave(change);
          closeModal();
        }}
      />
    </Modal>
  );
}

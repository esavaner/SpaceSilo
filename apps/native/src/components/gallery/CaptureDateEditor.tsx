import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, Input, InputInfo, Tabs, useModal } from '@repo/shared/native';
import { formInputActions, useInputSequence } from '../FormInput';
import { FormModal } from '../modals/Confirm.modal';
import { captureOffsetMinutes, formatCaptureDate, parseCaptureDate } from '../../utils/capture-date';
import { CompactStack, FormActions, WrappingGrid, SecondaryText } from '../layout';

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
  const [direction, setDirection] = useState('later');
  const [offset, setOffset] = useState({ days: '', hours: '', minutes: '' });
  const [submitted, setSubmitted] = useState(false);
  const capturedAt = initialDate ? parseCaptureDate(date) : null;
  const offsetMinutes = captureOffsetMinutes(offset.days, offset.hours, offset.minutes, direction === 'earlier');

  const save = () => {
    if (pending) return;
    setSubmitted(true);
    if (initialDate) {
      if (capturedAt) onSave({ capturedAt });
    } else if (offsetMinutes) onSave({ offsetMinutes });
  };

  const units = ['days', 'hours', 'minutes'] as const;
  const input = useInputSequence(save, units.length);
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
          required
          {...formInputActions(save)}
        />
      ) : (
        <>
          <Tabs
            accessibilityLabel={t('gallery.capture.offset')}
            items={[
              { value: 'earlier', label: t('gallery.capture.earlier'), disabled: pending },
              { value: 'later', label: t('gallery.capture.later'), disabled: pending },
            ]}
            value={direction}
            onValueChange={setDirection}
          />
          <WrappingGrid>
            {units.map((unit, index) => (
              <Input
                key={unit}
                {...input(index)}
                wrapperStyle={{ flexGrow: 1, flexBasis: 80 }}
                keyboardType="number-pad"
                disabled={pending}
                label={t(`gallery.capture.${unit}`)}
                placeholder="0"
                value={offset[unit]}
                onChangeText={(value) => setOffset((current) => ({ ...current, [unit]: value }))}
              />
            ))}
          </WrappingGrid>
          {submitted && !offsetMinutes && <InputInfo error>{t('gallery.capture.invalidOffset')}</InputInfo>}
        </>
      )}
      <SecondaryText>{t('gallery.capture.help')}</SecondaryText>
    </CompactStack>
  );
  return modalTitle ? (
    <FormModal
      size={initialDate ? 'standard' : 'wide'}
      title={modalTitle}
      confirmLabel={t('save')}
      loading={pending}
      onCancel={onCancel}
      onConfirm={save}
    >
      {fields}
    </FormModal>
  ) : (
    <CompactStack>
      {fields}
      <FormActions>
        <Button variant="secondary" onPress={onCancel} disabled={pending}>
          {t('cancel')}
        </Button>
        <Button onPress={save} loading={pending}>
          {t('save')}
        </Button>
      </FormActions>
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

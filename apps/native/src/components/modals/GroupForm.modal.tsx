import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import * as yup from 'yup';
import { yupResolver } from '@hookform/resolvers/yup';
import { useGroupActions } from '@/hooks/useGroupActions';
import { type GroupListItem } from '@/hooks/useGroupList';
import ColorPicker, { Panel1, Preview, HueSlider } from 'reanimated-color-picker';
import styled from 'styled-components/native';
import { Button, Input, Modal, ModalButtons, ModalTitle, theme, useModal } from '@repo/shared/native';

const PickerContainer = styled.View`
  width: 100%;
  max-width: 300px;
  align-self: center;
  align-items: center;
`;

const PickerRow = styled.View`
  flex-direction: row;
  gap: ${theme.spacing[200]};
`;

export const GroupFormModal = ({ group }: { group?: Pick<GroupListItem, 'id' | 'name' | 'color' | 'serverId'> }) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { createGroup, updateGroup, isPending } = useGroupActions();
  const title = t(group ? 'groups.details.editGroup' : 'groups.createModal.title');
  const name = yup.string().required(t('groups.createModal.validation.nameRequired'));
  const schema = yup.object().shape({
    name: group ? name.trim() : name,
    id: group ? yup.string().defined() : yup.string().required(t('groups.createModal.validation.groupIdRequired')),
    color: yup.string(),
  });

  const {
    handleSubmit,
    control,
    formState: { errors },
  } = useForm({
    resolver: yupResolver(schema),
    defaultValues: group && { id: group.id, name: group.name, color: group.color ?? '' },
  });

  return (
    <Modal closeLabel={t('common.actions.close')} accessibilityLabel={title}>
      <ModalTitle>{title}</ModalTitle>
      <Controller
        control={control}
        name="name"
        render={({ field }) => (
          <Input
            label={t('common.labels.name')}
            value={field.value}
            onChangeText={field.onChange}
            onBlur={field.onBlur}
            error={errors.name?.message}
          />
        )}
      />
      {!group && (
        <Controller
          control={control}
          name="id"
          render={({ field }) => (
            <Input
              label={t('common.labels.groupId')}
              value={field.value}
              onChangeText={field.onChange}
              onBlur={field.onBlur}
              error={errors.id?.message}
            />
          )}
        />
      )}
      <Controller
        control={control}
        name="color"
        render={({ field }) => (
          <PickerContainer style={group ? { alignItems: 'stretch' } : undefined}>
            <ColorPicker
              value={group ? field.value || group.color || '#ffffff' : undefined}
              style={{ width: '100%', gap: 10 }}
              onComplete={(value) => field.onChange(value.hex)}
            >
              <Preview />
              <PickerRow>
                <Panel1 style={{ flex: 1 }} />
                <HueSlider vertical />
              </PickerRow>
            </ColorPicker>
          </PickerContainer>
        )}
      />
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('common.actions.cancel')}
        </Button>
        <Button
          onPress={handleSubmit((values) => {
            if (group) {
              updateGroup({
                id: group.id,
                serverId: group.serverId,
                name: values.name,
                color: values.color?.trim() ? values.color : undefined,
              });
            } else {
              createGroup({ ...values, members: [] });
            }
          })}
          loading={isPending}
        >
          {t(group ? 'common.actions.save' : 'common.actions.create')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};

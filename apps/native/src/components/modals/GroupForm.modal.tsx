import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import * as yup from 'yup';
import { yupResolver } from '@hookform/resolvers/yup';
import { useGroupActions } from '@/hooks/useGroupActions';
import { type GroupListItem } from '@/hooks/useGroupList';
import { Button, ColorPicker, Input, Modal, ModalButtons, ModalTitle, baseColors, useModal } from '@repo/shared/native';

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
    defaultValues: group
      ? { id: group.id, name: group.name, color: group.color ?? '' }
      : { id: '', name: '', color: '' },
  });

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={title}>
      <ModalTitle>{title}</ModalTitle>
      <Controller
        control={control}
        name="name"
        render={({ field }) => (
          <Input
            label={t('name')}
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
              label={t('groupId')}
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
          <ColorPicker
            label={t('groups.details.color')}
            closeLabel={t('close')}
            value={field.value || baseColors.base.white}
            onValueChange={field.onChange}
            error={errors.color?.message}
          />
        )}
      />
      <ModalButtons>
        <Button variant="secondary" onPress={closeModal} disabled={isPending}>
          {t('cancel')}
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
          {t(group ? 'save' : 'create')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};

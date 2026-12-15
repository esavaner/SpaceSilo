import { FormInput, formInputActions, formSubmit } from '@/components/FormInput';
import { Controller, useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import * as yup from 'yup';
import { yupResolver } from '@hookform/resolvers/yup';
import { useGroupActions } from '@/hooks/useGroupActions';
import { type GroupListItem } from '@/hooks/useGroupList';
import { Button, ColorPicker, Modal, ModalButtons, ModalTitle, baseColors, useModal } from '@repo/shared/native';

export const GroupFormModal = ({ group }: { group?: Pick<GroupListItem, 'id' | 'name' | 'color' | 'serverId'> }) => {
  const { t } = useTranslation();
  const { closeModal } = useModal();
  const { createGroup, updateGroup, isPending } = useGroupActions();
  const title = t(group ? 'groups.edit' : 'groups.create');
  const schema = yup.object().shape({
    name: yup.string().trim().required(t('groups.nameRequired')),
    id: group
      ? yup.string().defined()
      : yup.string().required(t('groups.idRequired')).matches(/\S/, t('groups.idRequired')),
    color: yup.string(),
  });

  const {
    handleSubmit,
    setFocus,
    control,
    formState: { errors },
  } = useForm({
    resolver: yupResolver(schema),
    defaultValues: group
      ? { id: group.id, name: group.name, color: group.color ?? '' }
      : { id: '', name: '', color: '' },
  });

  const submit = formSubmit(
    handleSubmit,
    (values) => {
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
    },
    isPending
  );

  return (
    <Modal closeLabel={t('close')} accessibilityLabel={title}>
      <ModalTitle>{title}</ModalTitle>
      <FormInput
        control={control}
        name="name"
        label={t('name')}
        {...formInputActions(submit, group ? undefined : () => setFocus('id'))}
      />
      {!group && <FormInput control={control} name="id" label={t('groupId')} {...formInputActions(submit)} />}
      <Controller
        control={control}
        name="color"
        render={({ field }) => (
          <ColorPicker
            label={t('groups.color')}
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
        <Button onPress={submit} loading={isPending}>
          {t(group ? 'save' : 'create')}
        </Button>
      </ModalButtons>
    </Modal>
  );
};

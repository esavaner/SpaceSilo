import { Icon, useModal } from '@repo/shared/native';
import { useTranslation } from 'react-i18next';
import { FileCreateFolderModal } from '../modals/FileCreateFolder.modal';
import { UploadPickerModal } from '../modals/UploadPicker.modal';
import { UploadDetailsModal } from '../modals/UploadDetails.modal';
import { MenuAction, PageOptionsDropdown, PageOptionsSeparator } from './PageOptions.dropdown';
import type { FileFolder } from '@/hooks/useFileList';

type Props =
  | { kind: 'files'; folder?: FileFolder; compact: boolean; canAdd: boolean }
  | {
      kind: 'gallery';
      inAlbum: boolean;
      canCreateAlbum: boolean;
      canUpload: boolean;
      onCreateAlbum: () => void;
      onUpload: () => void;
    };

export function UploadDropdown(props: Props) {
  const { t } = useTranslation();
  const { openModal } = useModal();
  const files = props.kind === 'files';
  const create = files ? () => openModal(<FileCreateFolderModal folder={props.folder} />) : props.onCreateAlbum;
  const upload = files ? () => openModal(<UploadPickerModal kind="file" folder={props.folder} />) : props.onUpload;
  return (
    <PageOptionsDropdown kind="add" label={t('add')} compact={files && props.compact}>
      {({ closeAndRun }) => (
        <>
          <MenuAction
            label={t(files ? 'files.upload.title' : 'gallery.upload.title')}
            icon={Icon.CloudUpload}
            disabled={files ? !props.canAdd : !props.canUpload}
            onPress={() => closeAndRun(upload)}
          />
          <MenuAction
            label={t(files ? 'files.newFolder' : props.inAlbum ? 'albums.newSub' : 'albums.new')}
            icon={Icon.Folder}
            disabled={files ? !props.canAdd : !props.canCreateAlbum}
            onPress={() => closeAndRun(create)}
          />
          <PageOptionsSeparator />
          <MenuAction
            label={t('uploads.queue')}
            icon={Icon.Rows2}
            onPress={() => closeAndRun(() => openModal(<UploadDetailsModal />))}
          />
        </>
      )}
    </PageOptionsDropdown>
  );
}

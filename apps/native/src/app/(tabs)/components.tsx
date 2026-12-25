// Test page: keep example text here; do not add translations for this file.
import { Redirect, useRootNavigationState } from 'expo-router';
import { BaseLayout } from '@/components/base-layout';
import searchIllustration from '@/assets/images/search.png';
import { GroupBadge } from '@/components/GroupBadge';
import { WrappingGrid as Row } from '@/components/layout';
import { Fragment, useEffect, useState } from 'react';
import {
  Avatar,
  Badge,
  BrandMark,
  Icon,
  InfoNote,
  Text,
  Input,
  Textarea,
  SetPasswordInput,
  Loader,
  Checkbox,
  ColorPicker,
  OverflowFade,
  Button,
  Pagination,
  ProgressBar,
  Modal,
  ModalButtons,
  ModalError,
  Select,
  Dropdown,
  DropdownOption,
  Dropzone,
  EmptyState,
  LoadingState,
  ListRow,
  SideDrawer,
  Switch,
  Tabs,
  baseColors,
  contrastTextColor,
  theme,
  useModal,
  useThemeMode,
  type ThemeMode,
} from '@repo/shared/native';
import { toast } from '@/lib/toast';
import styled from 'styled-components/native';
import { PendingGroupInvites } from '@/components/PendingGroupInvites';

const Section = styled.View`
  border: 1px solid grey;
  border-radius: 8px;
  padding: 8px;
  display: flex;
  flex-direction: column;
  gap: 12px;
`;
const SectionHeader = styled(Text.H2)`
  margin-bottom: 16px;
  font-weight: 700;
`;
const SwatchGrid = styled.View`
  flex-direction: row;
  flex-wrap: wrap;
  gap: ${theme.spacing[100]};
`;
const Swatch = styled.View`
  width: 110px;
  min-height: 80px;
  border: 1px solid ${theme.colors.neutral.base};
  border-radius: ${theme.radius[200]};
  padding: 8px;
`;

type Palette = { readonly [name: string]: string | Palette };

function colorEntries(palette: Palette, prefix = ''): [string, string][] {
  return Object.entries(palette).flatMap(([name, value]): [string, string][] => {
    const token = `${prefix}${name}`;
    return typeof value === 'string' ? [[token, value]] : colorEntries(value, `${token}.`);
  });
}

function ColorPreview({
  palette,
  backdrop,
  withGroupTitle,
}: {
  palette: Palette;
  backdrop: string;
  withGroupTitle?: boolean;
}) {
  return Object.entries(palette).map(([group, value]) => (
    <Fragment key={group}>
      {withGroupTitle && typeof value !== 'string' && <Text.Label role="heading">{group}</Text.Label>}
      <SwatchGrid>
        {colorEntries({ [group]: value }).map(([token, hex]) => {
          const color = contrastTextColor(hex, backdrop);
          return (
            <Swatch key={token} aria-hidden style={{ backgroundColor: hex }}>
              <Text.Caption color={color}>{token}</Text.Caption>
              <Text.S color={color}>{hex}</Text.S>
            </Swatch>
          );
        })}
      </SwatchGrid>
    </Fragment>
  ));
}

export default function ComponentsPage() {
  const rootNavigationState = useRootNavigationState();
  const { openModal, closeModal } = useModal();
  const { mode: themeMode, setMode: setThemeMode, colors } = useThemeMode();
  const [name, setName] = useState('');
  const [invalidValue, setInvalidValue] = useState('Invalid value');
  const [description, setDescription] = useState('');
  const [updatesEnabled, setUpdatesEnabled] = useState(false);
  const [showFullPageLoader, setShowFullPageLoader] = useState(false);
  const [currentPage, setCurrentPage] = useState(0);
  const [selectedColor, setSelectedColor] = useState('blue');
  const [selectedColors, setSelectedColors] = useState<string[]>(['green']);
  const [accentColor, setAccentColor] = useState<string>(baseColors.teal[500]);
  const [markerColor, setMarkerColor] = useState<string>(baseColors.base.white);
  const [lastAction, setLastAction] = useState('');
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('overview');
  const [notificationsEnabled, setNotificationsEnabled] = useState(true);
  const colorOptions = [
    { label: 'Blue', value: 'blue' },
    { label: 'Green', value: 'green' },
    { label: 'Red', value: 'red' },
    ...Array.from({ length: 20 }, (_, index) => ({
      label: `Color ${index + 1}`,
      value: `color-${index + 1}`,
    })),
  ];

  const openExample = (example: 'standard' | 'long' | 'locked' | 'empty') =>
    openModal(
      <Modal
        title={example === 'empty' ? 'Choose a destination' : 'Example dialog'}
        size={example === 'long' ? 'wide' : undefined}
        closeLabel="Close example"
        disableClickOutside={example === 'locked'}
      >
        {example === 'empty' ? (
          <EmptyState description="No writable folders are available." />
        ) : (
          <>
            <Text.M>
              {example === 'locked'
                ? 'Backdrop taps are disabled. Close with the button, Escape, or Android Back.'
                : 'Resize the window or open the keyboard to check the scrolling area and actions.'}
            </Text.M>
            <Input label="Modal value" placeholder="Check keyboard and focus" />
            <ModalError>Example validation error.</ModalError>
          </>
        )}
        {example === 'long' &&
          Array.from({ length: 30 }, (_, index) => <Text.M key={index}>Modal row {index + 1}</Text.M>)}
        <ModalButtons>
          <Button variant="secondary" onPress={closeModal}>
            Cancel
          </Button>
          <Button disabled={example === 'empty'} onPress={closeModal}>
            Done
          </Button>
          {example !== 'empty' && (
            <Button
              onPress={() => {
                setShowFullPageLoader(true);
                closeModal();
              }}
            >
              Close dialog while loading
            </Button>
          )}
          {example === 'standard' && (
            <Button
              onPress={() => {
                closeModal();
                openExample('long');
              }}
            >
              Replace while closing
            </Button>
          )}
        </ModalButtons>
      </Modal>
    );

  useEffect(() => {
    if (!showFullPageLoader) return;

    const timer = setTimeout(() => setShowFullPageLoader(false), 3000);
    return () => clearTimeout(timer);
  }, [showFullPageLoader]);

  if (!__DEV__) return <Redirect href="/gallery" />;
  if (!rootNavigationState?.key) return null;

  return (
    <>
      <SideDrawer
        accessibilityLabel="Right drawer"
        open={rightDrawerOpen}
        side="right"
        mode="overlay"
        onClose={() => setRightDrawerOpen(false)}
        panel={
          <>
            <Button onPress={() => setRightDrawerOpen(false)}>Close right drawer</Button>
            <Button accessibilityState={{ expanded: leftDrawerOpen }} onPress={() => setLeftDrawerOpen(true)}>
              Open nested left drawer
            </Button>
            <SideDrawer
              accessibilityLabel="Left drawer"
              open={leftDrawerOpen}
              mode="overlay"
              onClose={() => setLeftDrawerOpen(false)}
              panel={<Button onPress={() => setLeftDrawerOpen(false)}>Close left drawer</Button>}
            />
          </>
        }
      />
      <BaseLayout title="Components" style={{ backgroundColor: colors.surface.medium }}>
        <PendingGroupInvites />
        <Section>
          <SectionHeader>Button</SectionHeader>
          <Row>
            <Button size="small" onPress={() => setUpdatesEnabled((enabled) => !enabled)}>
              Small
            </Button>
            <Button size="medium">Medium</Button>
            <Button size="large">Large</Button>
          </Row>
          <Row>
            <Button isIcon size="small" variant="tertiary" accessibilityLabel="Details">
              <Icon.Info size={20} aria-hidden />
            </Button>
            <Button isIcon variant="secondary" accessibilityLabel="Refresh" loading>
              <Icon.RefreshCw aria-hidden />
            </Button>
            <Button isIcon size="large" variant="destructive" accessibilityLabel="Delete" disabled>
              <Icon.Trash aria-hidden />
            </Button>
          </Row>
          {(['primary', 'secondary', 'tertiary', 'destructive', 'link'] as const).map((variant) => (
            <Row key={variant}>
              <Button variant={variant} href={variant === 'link' ? '#' : undefined}>
                {variant[0].toUpperCase() + variant.slice(1)}
              </Button>
              <Button variant={variant} loading>
                Loading
              </Button>
              <Button variant={variant} disabled>
                Disabled
              </Button>
            </Row>
          ))}
        </Section>

        <Section>
          <SectionHeader>Badge</SectionHeader>
          <Row>
            <Badge>Neutral</Badge>
            <Badge variant="success">Success</Badge>
            <Badge variant="warning">Warning</Badge>
            <Badge variant="error">Error</Badge>
            <Badge variant="info">Info</Badge>
          </Row>
          <Row>
            <Badge size="sm">Small</Badge>
            <Badge size="md">Medium</Badge>
            <Badge size="lg">Large</Badge>
          </Row>
          <Badge backgroundColor="#ef8354">Custom color</Badge>
          <Row style={{ alignItems: 'center' }}>
            <GroupBadge group={{ name: 'Shelf', personal: false, color: baseColors.teal[500] }} />
            <GroupBadge group={{ name: 'Compact shelf', personal: false, color: baseColors.teal[500] }} compact />
            <GroupBadge group={{ name: 'Personal', personal: true }} />
          </Row>
        </Section>

        <Section>
          <SectionHeader>Shared text</SectionHeader>
          <Text.H1>Heading 1</Text.H1>
          <Text.H2>Heading 2</Text.H2>
          <Text.H3>Heading 3</Text.H3>
          <Text.L>Text L</Text.L>
          <Text.M>Text M</Text.M>
          <Text.S>Text S</Text.S>
          <Text.Button>Button text</Text.Button>
          <Text.Label>Label text</Text.Label>
          <Text.Caption>Caption text</Text.Caption>
          <Text.FormLabel>Form label text</Text.FormLabel>
          <Text.FormPlaceholder>Form placeholder text</Text.FormPlaceholder>
          <Text.FormMessage>Form message text</Text.FormMessage>
        </Section>
        <Section>
          <SectionHeader>Info note</SectionHeader>
          <InfoNote>Everyone with access to this shelf can see these files.</InfoNote>
          <InfoNote details={{ label: 'Details', text: 'You can retry a transfer during this session.' }}>
            Keep the app open until the transfer finishes.
          </InfoNote>
        </Section>
        <Section>
          <SectionHeader>Input</SectionHeader>
          <Input
            label="Display name"
            placeholder="Enter a display name"
            info="This is how your name appears to others."
            value={name}
            onChangeText={setName}
            required
          />
          <Input
            label="Invalid input"
            error="This value is invalid."
            value={invalidValue}
            onChangeText={setInvalidValue}
            leftIcon={<Icon.Eye />}
          />
          <Input label="Disabled input" disabled icon={<Icon.Eye />} />
        </Section>
        <Section>
          <SectionHeader>Input variations</SectionHeader>
          <Textarea
            label="Textarea"
            placeholder="Write more than one line"
            info="Try entering multiple lines."
            value={description}
            onChangeText={setDescription}
          />
          <SetPasswordInput
            label="Password"
            defaultValue="Example1"
            requirementStatusLabel={(label, met) => [label, met ? 'Met' : 'Unmet'].join(', ')}
          />
        </Section>
        <Section>
          <SectionHeader>Color picker</SectionHeader>
          <ColorPicker label="Accent color" closeLabel="Close" value={accentColor} onValueChange={setAccentColor} />
          <ColorPicker
            label="Marker color"
            closeLabel="Close"
            value={markerColor}
            onValueChange={setMarkerColor}
            error={markerColor.toLowerCase() === baseColors.base.white ? 'Choose a color other than white.' : undefined}
          />
          <ColorPicker
            label="Disabled color"
            closeLabel="Close"
            value={accentColor}
            onValueChange={setAccentColor}
            disabled
          />
        </Section>
        <Section>
          <SectionHeader>Select and dropdown</SectionHeader>
          <Select
            label="Favorite color"
            options={colorOptions}
            value={selectedColor}
            onValueChange={setSelectedColor}
            searchable
            closeLabel="Close colors"
          />
          <Select
            label="Multiple colors"
            options={colorOptions}
            value={selectedColors}
            onValuesChange={setSelectedColors}
            multiple
            searchable
            closeLabel="Close multiple colors"
          />
          <Select label="Required color" options={colorOptions} error="Please choose a color." required />
          <Select label="Disabled color" options={colorOptions} defaultValue="green" disabled />
          <Select label="Empty colors" options={[]} noOptionsLabel="No colors available" />
          <Dropdown
            label="Color actions"
            closeLabel="Close actions"
            trigger={(props) => (
              <Button {...props} variant="secondary">
                Color actions
              </Button>
            )}
          >
            {({ closeAndRun }) => (
              <>
                <DropdownOption onPress={() => closeAndRun(() => setLastAction('blue'))}>
                  <Icon.Eye size={20} aria-hidden />
                  <Text.S>Use blue</Text.S>
                </DropdownOption>
                <DropdownOption disabled>
                  <Text.S>Unavailable action</Text.S>
                </DropdownOption>
              </>
            )}
          </Dropdown>
          <Text.S>Last action: {lastAction || 'none'}</Text.S>
        </Section>
        <Section>
          <SectionHeader>Checkbox</SectionHeader>
          <Checkbox
            id={'updates-checkbox'}
            label="Email me updates"
            checked={updatesEnabled}
            onValueChange={setUpdatesEnabled}
            info="You can change this preference later."
          />
          <Checkbox label="Agreement" error="Please confirm this choice." />
          <Checkbox label="Disabled checkbox" disabled defaultChecked />
        </Section>
        <Section>
          <SectionHeader>Loader</SectionHeader>
          <Loader block />
          <Button onPress={() => setShowFullPageLoader(true)}>Show full page loader</Button>
        </Section>
        <Section>
          <SectionHeader>Progress and dropzone</SectionHeader>
          <ProgressBar label="Example upload progress" value={35} />
          <Dropzone
            accessibilityLabel="Choose example files"
            accessibilityRole="button"
            onPress={() => setLastAction('choose files')}
            onFilesDrop={(files) => setLastAction(`${files.length} dropped`)}
          >
            <Icon.FileText size={28} color={colors.primary.default} aria-hidden />
            <Text.L>Drop files here or choose files</Text.L>
          </Dropzone>
          <Dropzone disabled accessibilityLabel="Disabled file drop">
            <Text.S color={colors.text.secondary}>Drop unavailable</Text.S>
          </Dropzone>
        </Section>
        <Section>
          <SectionHeader>Toast</SectionHeader>
          <Row>
            <Button onPress={() => toast.success('demo', 'Changes saved')}>Success toast</Button>
            <Button variant="secondary" onPress={() => toast.info('demo', 'A useful update')}>
              Info toast
            </Button>
            <Button variant="secondary" onPress={() => toast.warning('demo', 'Check this setting')}>
              Warning toast
            </Button>
            <Button variant="destructive" onPress={() => toast.error('demo', 'Unable to save')}>
              Error toast
            </Button>
          </Row>
        </Section>
        <Section>
          <SectionHeader>Tabs</SectionHeader>
          <Tabs
            accessibilityLabel="Example sections"
            items={[
              { label: 'Overview', value: 'overview' },
              { label: 'Activity', value: 'activity' },
              { label: 'Archived', value: 'archived', disabled: true },
            ]}
            value={activeTab}
            onValueChange={setActiveTab}
          />
          <Text.S>Active tab: {activeTab}</Text.S>
        </Section>
        <Section>
          <SectionHeader>Switch</SectionHeader>
          <Switch
            label="Enable notifications"
            info="This preference can be changed later."
            checked={notificationsEnabled}
            onValueChange={setNotificationsEnabled}
          />
          <Switch label="Right-aligned toggle" reverse />
          <Switch label="Disabled switch" disabled checked />
          <Switch label="Invalid switch" error="Choose another value." />
        </Section>
        <Section>
          <SectionHeader>Loading state</SectionHeader>
          <LoadingState label="Loading projects..." />
        </Section>
        <Section>
          <SectionHeader>Empty state</SectionHeader>
          <EmptyState
            title="No projects yet"
            description="Create the first project to start organizing your files."
            action={<Button variant="secondary">Create project</Button>}
          />
          <EmptyState illustration={searchIllustration} title="No matching projects" />
        </Section>
        <Section>
          <SectionHeader>List row</SectionHeader>
          <ListRow
            leading={<Avatar alt="Ada Lovelace" />}
            title="Ada Lovelace"
            description="ada@example.com"
            trailing={<Icon.ChevronRight size={18} color={colors.text.secondary} aria-hidden />}
            onPress={() => setLastAction('list row')}
          />
          <ListRow
            title="Selected row"
            description="Use selected for active list items."
            selected
            trailing={<Icon.Check size={18} color={colors.primary.default} aria-hidden />}
          />
        </Section>
        <Section>
          <SectionHeader>Pagination</SectionHeader>
          <Pagination perPage={10} totalCount={80} currentPage={currentPage} paginate={setCurrentPage} />
          <Pagination
            perPage={10}
            totalCount={80}
            currentPage={currentPage}
            paginate={setCurrentPage}
            variant="simple"
            jumper
          />
        </Section>
        <Section>
          <SectionHeader>Modal</SectionHeader>
          <Row>
            <Button onPress={() => openExample('standard')}>Open modal</Button>
            <Button onPress={() => openExample('empty')}>Open empty modal</Button>
            <Button onPress={() => openExample('long')}>Open long modal</Button>
            <Button onPress={() => openExample('locked')}>Open modal no backdrop</Button>
          </Row>
        </Section>
        <Section>
          <SectionHeader>Overflow fade</SectionHeader>
          <OverflowFade maxHeight={140}>
            {Array.from({ length: 8 }, (_, index) => (
              <Text.M key={index}>Scrollable item {index + 1}</Text.M>
            ))}
          </OverflowFade>
        </Section>
        <Section>
          <SectionHeader>Side drawers</SectionHeader>
          <Button accessibilityState={{ expanded: rightDrawerOpen }} onPress={() => setRightDrawerOpen(true)}>
            Open full-screen right overlay
          </Button>
        </Section>

        <Section>
          <SectionHeader>Stowfinch</SectionHeader>
          <Row>
            {[16, 28, 52, 112].map((size) => (
              <BrandMark key={size} size={size} />
            ))}
          </Row>
        </Section>

        <Section>
          <SectionHeader>Avatar</SectionHeader>
          <Avatar size="sm" alt="Stowfinch" />
          <Avatar alt="Project Atlas" color="#ef8354" />
          <Avatar size="lg" alt="Stowfinch" color="#1f8a70" />
        </Section>
        <Section>
          <SectionHeader>Base colors</SectionHeader>
          <ColorPreview palette={baseColors} backdrop={colors.surface.medium} />
        </Section>
        <Section>
          <SectionHeader>Semantic colors</SectionHeader>
          <Select
            label="Theme"
            options={[
              { label: 'Light', value: 'light' },
              { label: 'Dark', value: 'dark' },
              { label: 'Follow device', value: 'system' },
            ]}
            value={themeMode}
            onValueChange={(value) => setThemeMode(value as ThemeMode)}
          />
          <ColorPreview palette={colors} backdrop={colors.surface.medium} withGroupTitle />
        </Section>
      </BaseLayout>
      {showFullPageLoader && <Loader fullPage title="Stowfinch" onRequestClose={() => setShowFullPageLoader(false)} />}
    </>
  );
}

// Test page: keep example text here; do not add translations for this file.
import { Redirect, useRootNavigationState } from 'expo-router';
import { BaseLayout } from '@/components/base-layout';
import searchIllustration from '@repo/shared/illustrations/search.png';
import { ShelfBadge } from '@/components/ShelfBadge';
import { WrappingGrid as Row } from '@/components/layout';
import { Fragment, useEffect, useState, type PropsWithChildren } from 'react';
import {
  Avatar,
  Badge,
  BrandMark,
  Icon,
  IconButton,
  Disclosure,
  InfoNote,
  Text,
  Input,
  SearchInput,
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
  Select,
  Dropdown,
  DropdownAction,
  Dropzone,
  EmptyState,
  LoadingState,
  ListRow,
  SideDrawer,
  Switch,
  Tabs,
  baseColors,
  contrastTextColor,
  randomHexColor,
  theme,
  useModal,
  useThemeMode,
  type ThemeMode,
} from '@repo/shared/native';
import { toast } from '@/lib/toast';
import styled from 'styled-components/native';
import { PendingShelfInvites } from '@/components/PendingShelfInvites';

const SectionBody = styled.View`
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

function Section({ title, children }: PropsWithChildren<{ title: string }>) {
  return (
    <SectionBody>
      <SectionHeader>{title}</SectionHeader>
      {children}
    </SectionBody>
  );
}

const RailExample = styled.View`
  height: 72px;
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
  const [search, setSearch] = useState('');
  const [updatesEnabled, setUpdatesEnabled] = useState(false);
  const [showFullPageLoader, setShowFullPageLoader] = useState(false);
  const [currentPage, setCurrentPage] = useState(0);
  const [selectedColor, setSelectedColor] = useState('blue');
  const [selectedColors, setSelectedColors] = useState<string[]>(['green']);
  const [accentColor, setAccentColor] = useState(randomHexColor);
  const [markerColor, setMarkerColor] = useState<string>(baseColors.base.white);
  const [lastAction, setLastAction] = useState('');
  const [leftDrawerOpen, setLeftDrawerOpen] = useState(false);
  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);
  const [railOpen, setRailOpen] = useState(false);
  const [activeTab, setActiveTab] = useState('overview');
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
        pinnedHeader={example === 'long' ? <Text.Label>Summary stays visible while rows scroll</Text.Label> : undefined}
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
            <Input label="Modal value" placeholder="Check keyboard and focus" error="Example validation error." />
          </>
        )}
        {example === 'long' &&
          Array.from({ length: 30 }, (_, index) => <Text.M key={index}>Modal row {index + 1}</Text.M>)}
        <ModalButtons>
          <Button variant="secondary" onPress={closeModal}>
            Cancel
          </Button>
          {example !== 'empty' && (
            <Button
              variant="secondary"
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
              variant="secondary"
              onPress={() => {
                closeModal();
                openExample('long');
              }}
            >
              Replace while closing
            </Button>
          )}
          <Button disabled={example === 'empty'} onPress={closeModal}>
            Done
          </Button>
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
        <PendingShelfInvites />
        <Section title="Button">
          <Row>
            <Button size="small" onPress={() => setUpdatesEnabled((enabled) => !enabled)}>
              Small
            </Button>
            <Button size="medium">Medium</Button>
            <Button size="large">Large</Button>
          </Row>
          <Row>
            <IconButton
              icon={Icon.Info}
              size="small"
              accessibilityLabel="Details"
              onPress={() => setLastAction('details')}
            />
            <IconButton icon={Icon.RefreshCw} variant="secondary" accessibilityLabel="Refresh" loading />
            <IconButton icon={Icon.Trash} size="large" variant="destructive" accessibilityLabel="Delete" disabled />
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

        <Section title="Badge">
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
            <ShelfBadge shelf={{ name: 'Shelf', personal: false, color: baseColors.teal[500] }} />
            <ShelfBadge shelf={{ name: 'Compact shelf', personal: false, color: baseColors.teal[500] }} compact />
            <ShelfBadge shelf={{ name: 'Personal', personal: true, color: null }} />
          </Row>
        </Section>

        <Section title="Shared text">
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
        <Section title="Info note">
          <Disclosure label="Show details">
            <Text.S>More information about the selected files.</Text.S>
          </Disclosure>
          <InfoNote>Everyone with access to this shelf can see these files.</InfoNote>
          <InfoNote details={{ label: 'Details', text: 'You can retry a transfer during this session.' }}>
            Keep the app open until the transfer finishes.
          </InfoNote>
        </Section>
        <Section title="Input">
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
            defaultValue="Invalid value"
            leftIcon={<Icon.Eye />}
          />
          <Input label="Disabled input" disabled info="This field is locked." icon={<Icon.Eye />} />
        </Section>
        <Section title="Input variations">
          <SearchInput label="Search" value={search} onChangeText={setSearch} clearLabel="Clear search" />
          <SearchInput label="Disabled search" value={search} onChangeText={setSearch} disabled />
          <SearchInput label="Invalid search" value={search} onChangeText={setSearch} error="Search unavailable." />
          <Textarea label="Textarea" placeholder="Write more than one line" info="Try entering multiple lines." />
          <SetPasswordInput
            label="Password"
            defaultValue="Example1"
            requirementStatusLabel={(label, met) => [label, met ? 'Met' : 'Unmet'].join(', ')}
          />
        </Section>
        <Section title="Color picker">
          <ColorPicker
            label="Accent color"
            closeLabel="Close"
            value={accentColor}
            onValueChange={setAccentColor}
            randomizeLabel="Randomize accent color"
          />
          <ColorPicker
            label="Marker color"
            randomizeLabel="Randomize marker color"
            closeLabel="Close"
            value={markerColor}
            onValueChange={setMarkerColor}
            error={markerColor.toLowerCase() === baseColors.base.white ? 'Choose a color other than white.' : undefined}
          />
          <ColorPicker
            label="Disabled color"
            randomizeLabel="Randomize disabled color"
            closeLabel="Close"
            value={accentColor}
            onValueChange={setAccentColor}
            disabled
          />
        </Section>
        <Section title="Select and dropdown">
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
          <Select
            label="Required color"
            closeLabel="Close"
            options={colorOptions}
            error="Please choose a color."
            required
          />
          <Select label="Disabled color" closeLabel="Close" options={colorOptions} defaultValue="green" disabled />
          <Select label="Empty colors" closeLabel="Close" options={[]} noOptionsLabel="No colors available" />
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
                <DropdownAction
                  label="Use blue"
                  icon={Icon.Eye}
                  closeAndRun={closeAndRun}
                  onPress={() => setLastAction('blue')}
                />
                <DropdownAction
                  label="Unavailable action"
                  disabled
                  icon={Icon.Pencil}
                  closeAndRun={closeAndRun}
                  onPress={() => setLastAction('edit')}
                />
                <DropdownAction
                  label="Clear last action"
                  destructive
                  icon={Icon.Trash}
                  closeAndRun={closeAndRun}
                  onPress={() => setLastAction('')}
                />
              </>
            )}
          </Dropdown>
          <Text.S>Last action: {lastAction || 'none'}</Text.S>
        </Section>
        <Section title="Checkbox">
          <Checkbox
            id={'updates-checkbox'}
            label="Email me updates"
            checked={updatesEnabled}
            onValueChange={setUpdatesEnabled}
            info="You can change this preference later."
          />
          <Checkbox required label="Agreement" error="Please confirm this choice." />
          <Checkbox label="Disabled checkbox" disabled defaultChecked />
        </Section>
        <Section title="Loader">
          <Loader block />
          <Button onPress={() => setShowFullPageLoader(true)}>Show full page loader</Button>
        </Section>
        <Section title="Progress and dropzone">
          <ProgressBar label="Example upload progress" value={35} />
          <Dropzone
            accessibilityLabel="Choose example files"
            onPress={() => setLastAction('choose files')}
            onWebFiles={(files) => setLastAction(`${files.length} selected`)}
          >
            <Icon.FileText size={28} color={colors.primary.default} aria-hidden />
            <Text.L>Drop files here or choose files</Text.L>
          </Dropzone>
          <Dropzone disabled accessibilityLabel="Disabled file drop">
            <Text.S color={colors.text.secondary}>Drop unavailable</Text.S>
          </Dropzone>
        </Section>
        <Section title="Toast">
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
        <Section title="Tabs">
          {(['horizontal', 'vertical'] as const).map((orientation) => (
            <Tabs
              key={orientation}
              accessibilityLabel={orientation === 'vertical' ? 'Vertical sections' : 'Example sections'}
              orientation={orientation}
              items={[
                { label: 'Overview', value: 'overview' },
                { label: 'Activity', value: 'activity' },
                { label: 'Archived', value: 'archived', disabled: true },
              ]}
              value={activeTab}
              onValueChange={setActiveTab}
            />
          ))}
          <Text.S>Active tab: {activeTab}</Text.S>
        </Section>
        <Section title="Switch">
          <Switch label="Enable notifications" info="This preference can be changed later." defaultChecked />
          <Switch label="Right-aligned toggle" reverse />
          <Switch label="Disabled switch" disabled checked />
          <Switch label="Invalid switch" error="Choose another value." />
        </Section>
        <Section title="Loading state">
          <LoadingState label="Loading projects..." />
        </Section>
        <Section title="Empty state">
          <EmptyState
            title="No projects yet"
            description="Create the first project to start organizing your files."
            action={<Button variant="secondary">Create project</Button>}
          />
          <EmptyState illustration={searchIllustration} title="No matching projects" />
          <EmptyState compact title="No members" description="Invite someone to get started." />
        </Section>
        <Section title="List row">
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
        <Section title="Pagination">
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
        <Section title="Modal">
          <Row>
            <Button onPress={() => openExample('standard')}>Open modal</Button>
            <Button onPress={() => openExample('empty')}>Open empty modal</Button>
            <Button onPress={() => openExample('long')}>Open long modal</Button>
            <Button onPress={() => openExample('locked')}>Open modal no backdrop</Button>
          </Row>
        </Section>
        <Section title="Overflow fade">
          <OverflowFade maxHeight={140}>
            {Array.from({ length: 8 }, (_, index) => (
              <Text.M key={index}>Scrollable item {index + 1}</Text.M>
            ))}
          </OverflowFade>
        </Section>
        <Section title="Side drawers">
          <RailExample>
            <SideDrawer
              mode="rail"
              collapsedWidth={60}
              width={200}
              open={railOpen}
              panel={
                <Button
                  variant="tertiary"
                  accessibilityLabel="Toggle navigation"
                  accessibilityState={{ expanded: railOpen }}
                  onPress={() => setRailOpen(!railOpen)}
                >
                  <Icon.PanelLeft size={20} aria-hidden />
                  {railOpen && 'Navigation'}
                </Button>
              }
            >
              <Text.M>Page content stays in place as the rail expands.</Text.M>
            </SideDrawer>
          </RailExample>
          <Button accessibilityState={{ expanded: rightDrawerOpen }} onPress={() => setRightDrawerOpen(true)}>
            Open full-screen right overlay
          </Button>
        </Section>

        <Section title="Stowfinch">
          <Row>
            {[16, 28, 52, 112].map((size) => (
              <BrandMark key={size} size={size} />
            ))}
          </Row>
        </Section>

        <Section title="Avatar">
          <Avatar size="sm" alt="Stowfinch" />
          <Avatar alt="Project Atlas" color="#ef8354" />
          <Avatar size="lg" alt="Stowfinch" color="#1f8a70" />
        </Section>
        <Section title="Base colors">
          <ColorPreview palette={baseColors} backdrop={colors.surface.medium} />
        </Section>
        <Section title="Semantic colors">
          <Select
            label="Theme"
            closeLabel="Close"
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

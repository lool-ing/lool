<!--
  Authored for lool. Not ported from upstream.

  Icon — one icon set (Lucide, ISC) behind a small name map, so call
  sites stay `<Icon name="x" />` and only the icons we use are bundled.
  Decorative icons (next to a text label) are aria-hidden; a standalone
  icon must pass decorative={false} and an aria-label.
-->
<script module lang="ts">
  import type { Component } from 'svelte';
  import ArrowLeft from '@lucide/svelte/icons/arrow-left';
  import ArrowLeftRight from '@lucide/svelte/icons/arrow-left-right';
  import ArrowRight from '@lucide/svelte/icons/arrow-right';
  import ArrowUpRight from '@lucide/svelte/icons/arrow-up-right';
  import Check from '@lucide/svelte/icons/check';
  import ChevronUp from '@lucide/svelte/icons/chevron-up';
  import ChevronDown from '@lucide/svelte/icons/chevron-down';
  import ChevronRight from '@lucide/svelte/icons/chevron-right';
  import Circle from '@lucide/svelte/icons/circle';
  import Clock from '@lucide/svelte/icons/clock';
  import CornerDownRight from '@lucide/svelte/icons/corner-down-right';
  import CreditCard from '@lucide/svelte/icons/credit-card';
  import Drum from '@lucide/svelte/icons/drum';
  import Download from '@lucide/svelte/icons/download';
  import FolderOpen from '@lucide/svelte/icons/folder-open';
  import Gift from '@lucide/svelte/icons/gift';
  import House from '@lucide/svelte/icons/house';
  import Info from '@lucide/svelte/icons/info';
  import Key from '@lucide/svelte/icons/key';
  import List from '@lucide/svelte/icons/list';
  import Maximize from '@lucide/svelte/icons/maximize';
  import Menu from '@lucide/svelte/icons/menu';
  import Mic from '@lucide/svelte/icons/mic';
  import Minimize from '@lucide/svelte/icons/minimize';
  import Minus from '@lucide/svelte/icons/minus';
  import Pause from '@lucide/svelte/icons/pause';
  import Pencil from '@lucide/svelte/icons/pencil';
  import Play from '@lucide/svelte/icons/play';
  import Plus from '@lucide/svelte/icons/plus';
  import Printer from '@lucide/svelte/icons/printer';
  import Radio from '@lucide/svelte/icons/radio';
  import Search from '@lucide/svelte/icons/search';
  import Settings from '@lucide/svelte/icons/settings';
  import Shuffle from '@lucide/svelte/icons/shuffle';
  import Strikethrough from '@lucide/svelte/icons/strikethrough';
  import Sun from '@lucide/svelte/icons/sun';
  import TriangleAlert from '@lucide/svelte/icons/triangle-alert';
  import Trophy from '@lucide/svelte/icons/trophy';
  import UserPlus from '@lucide/svelte/icons/user-plus';
  import Users from '@lucide/svelte/icons/users';
  import X from '@lucide/svelte/icons/x';

  const ICONS = {
    home: House,
    radio: Radio,
    list: List,
    'arrow-up-right': ArrowUpRight,
    download: Download,
    drum: Drum,
    gift: Gift,
    key: Key,
    settings: Settings,
    check: Check,
    menu: Menu,
    x: X,
    users: Users,
    'user-plus': UserPlus,
    search: Search,
    plus: Plus,
    edit: Pencil,
    info: Info,
    'chevron-right': ChevronRight,
    'chevron-down': ChevronDown,
    'chevron-up': ChevronUp,
    shuffle: Shuffle,
    'alert-triangle': TriangleAlert,
    printer: Printer,
    'arrow-right': ArrowRight,
    'arrow-left': ArrowLeft,
    'arrow-left-right': ArrowLeftRight,
    minus: Minus,
    play: Play,
    pause: Pause,
    'folder-open': FolderOpen,
    'corner-down-right': CornerDownRight,
    'credit-card': CreditCard,
    circle: Circle,
    clock: Clock,
    mic: Mic,
    trophy: Trophy,
    sun: Sun,
    maximize: Maximize,
    minimize: Minimize,
    strikethrough: Strikethrough,
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  } satisfies Record<string, Component<any>>;
  export type IconName = keyof typeof ICONS;
</script>

<script lang="ts">
  interface Props {
    name: IconName;
    size?: number;
    /** Decorative icons (paired with a text label) get aria-hidden;
     * standalone icons MUST set this false AND pass an aria-label. */
    decorative?: boolean;
    'aria-label'?: string;
    fill?: string;
    class?: string;
  }

  let { name, size = 18, decorative = true, ...rest }: Props = $props();
  const Glyph = $derived(ICONS[name]!);
</script>

<Glyph
  {size}
  strokeWidth={2}
  aria-hidden={decorative ? 'true' : undefined}
  role={decorative ? undefined : 'img'}
  {...rest}
/>

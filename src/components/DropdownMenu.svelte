<script lang="ts">
  import { onDestroy, untrack } from 'svelte';
  import { ChevronDown, Check } from 'lucide-svelte';

  export interface DropdownOption {
    id: string;
    label: string;
    shortLabel?: string;
    description?: string;
  }

  interface Props {
    value: string;
    options: readonly DropdownOption[];
    compact?: boolean;
    align?: 'left' | 'right';
    maxHeightClass?: string;
    collapseSignal?: number;
    onSelect: (id: string) => void;
    onOpenChange?: (open: boolean) => void;
  }

  let {
    value,
    options,
    compact = true,
    align = 'left',
    maxHeightClass = 'max-h-[196px]',
    collapseSignal = 0,
    onSelect,
    onOpenChange,
  }: Props = $props();
  let open = $state(false);
  let menuRoot = $state<HTMLDivElement | null>(null);

  const selected = $derived(options.find((o) => o.id === value) ?? options[0]);
  let lastCollapseSignal = untrack(() => collapseSignal);

  $effect(() => {
    const sig = collapseSignal;
    if (sig !== lastCollapseSignal) {
      lastCollapseSignal = sig;
      if (untrack(() => open)) {
        setOpen(false);
      }
    }
  });

  onDestroy(() => {
    if (open) {
      open = false;
      onOpenChange?.(false);
    }
  });

  function setOpen(next: boolean) {
    if (open === next) return;
    open = next;
    onOpenChange?.(next);
  }

  function handlePick(id: string) {
    onSelect(id);
    setOpen(false);
  }

  function handleDocumentPointerDown(e: PointerEvent) {
    if (!open || !menuRoot) return;
    if (e.target instanceof Node && !menuRoot.contains(e.target)) {
      setOpen(false);
    }
  }

  function handleDocumentKeyDown(e: KeyboardEvent) {
    if (open && e.key === 'Escape') {
      e.stopPropagation();
      e.preventDefault();
      setOpen(false);
    }
  }
</script>

<svelte:document onpointerdown={handleDocumentPointerDown} onkeydown={handleDocumentKeyDown} />

<!-- svelte-ignore a11y_no_static_element_interactions -->
<div
  bind:this={menuRoot}
  onmousedown={(e) => e.stopPropagation()}
  class="relative inline-block text-left"
  data-no-drag
  data-tauri-drag-region="false"
>
  <button
    type="button"
    onclick={() => setOpen(!open)}
    aria-haspopup="listbox"
    aria-expanded={open}
    class="inline-flex items-center gap-1 rounded-lg border border-white/10 bg-white/[0.035] px-2 py-1 text-[11px] font-medium text-slate-200 hover:border-emerald-300/25 hover:bg-white/[0.08] cursor-pointer"
  >
    <span class={compact ? 'truncate max-w-[84px]' : 'truncate max-w-[200px]'}>
      {compact ? (selected?.shortLabel ?? selected?.label) : selected?.label}
    </span>
    <ChevronDown class="w-3 h-3 text-slate-400 transition-transform {open ? 'rotate-180' : ''}" />
  </button>

  {#if open}
    <div
      role="listbox"
      class="hud-menu absolute {align === 'right' ? 'right-0' : 'left-0'} mt-1.5 z-50 min-w-[196px] {maxHeightClass} overflow-y-auto hud-scroll rounded-xl p-1 backdrop-blur-2xl"
    >
      {#each options as option (option.id)}
        <button
          type="button"
          role="option"
          aria-selected={option.id === value}
          onclick={() => handlePick(option.id)}
          class="hud-menu-option w-full flex items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left text-[11px] cursor-pointer {option.id === value
            ? 'text-emerald-100'
            : 'text-slate-200 hover:bg-white/10'}"
        >
          <span class="flex flex-col">
            <span class="font-medium">{option.label}</span>
            {#if option.description}
              <span class="text-[10px] text-slate-400 leading-tight">{option.description}</span>
            {/if}
          </span>
          {#if option.id === value}
            <Check class="w-3.5 h-3.5 text-emerald-400 shrink-0" />
          {/if}
        </button>
      {/each}
    </div>
  {/if}
</div>

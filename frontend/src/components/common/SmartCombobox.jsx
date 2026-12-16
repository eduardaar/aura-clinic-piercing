import { elegantProductName } from "../../features/catalog/catalogUtils";
import { createPortal } from "react-dom";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, LoaderCircle, Search, X } from "lucide-react";
import { indexJewelry, jewelryFilters, matchJewelry, stockVariants } from "../../lib/jewelrySearch";
import { API_ORIGIN } from "../../lib/api";
import { useModal } from "./Crud";


import { Select } from "./Ui";
const PAGE_SIZE = 40;
const MAX_RESULTS = 200;
// Mesmo ponto de corte do CSS (@media (max-width: 640px)), onde a lista vira folha inferior.
const MOBILE_SHEET_MAX_WIDTH = 640;
const money = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });

function safeImageUrl(value) {
  const url = String(value || "").trim();
  if (/^https?:\/\//i.test(url)) return url;
  const match = /^(?:\/?api)?\/?uploads\/([^/?#][^?#]*)$/.exec(url);
  return match ? `${API_ORIGIN}/uploads/${match[1]}` : "";
}

function imagesFor(item, variant) {
  const gallery = (images) => (Array.isArray(images) ? images : []).flatMap((image) => [image.image_url, image.fallback_image_url]);
  const usesProductPhoto = !variant || stockVariants(item).length <= 1 || !variant.images?.length;
  const variantPhoto = variant && !Array.isArray(variant.images) ? variant.image_url || variant.photo_url : variant?.variant_image_url || variant?.image_url;
  return [...new Set([
    ...gallery(variant?.images), variantPhoto,
    ...(usesProductPhoto ? [item.primary_image_url, item.photo_url, item.image_url, ...gallery(item.images)] : []),
  ].map(safeImageUrl).filter(Boolean))];
}

function JewelryThumbnail({ item, variant, label }) {
  const [failed, setFailed] = useState([]);
  const picture = imagesFor(item, variant).find((url) => !failed.includes(url));
  return (
    <span className="smart-combobox-thumb">
      {picture ? <img src={picture} alt={label} loading="lazy" decoding="async"
        onError={() => setFailed((urls) => [...urls, picture])} />
        : <span aria-label="Sem foto" role="img">◇</span>}
    </span>
  );
}

function stock(item, includeAssembly = false) {
  const assembled = (row) => includeAssembly ? Number(row.available_to_assemble || 0) : 0;
  if (Array.isArray(item.variants) && item.variants.length) {
    return item.variants.reduce((total, variant) => total + Math.max(0, Number(variant.quantity || 0)) + assembled(variant), 0);
  }
  return Math.max(0, Number(item.quantity ?? item.inventory_quantity ?? 0)) + assembled(item);
}

function price(item) {
  const value = Number(item.sale_value || 0) || Number(item.sale_price_cents || 0) / 100;
  return money.format(value);
}

function compactMeasure(item) {
  const parts = [
    item.length || item.length_mm,
    item.thickness,
    item.diameter,
    item.size,
    item.stem_length,
    item.top_size_mm ? `Topo ${item.top_size_mm} mm` : "",
    item.thread_type
  ].filter((value, index, list) => Boolean(value) && list.indexOf(value) === index);
  return parts.join(" • ");
}

function defaultMeta(item) {
  return [item.category, item.material, item.color].filter(Boolean).join(" • ");
}

function stockStatus(item, includeAssembly = false) {
  const quantity = stock(item, includeAssembly);
  if (includeAssembly && quantity > stock(item)) {
    const ready = stock(item);
    return { label: ready ? "Disponível" : "Sob montagem", tone: "stock-ok", text: `${ready} montada(s) · ${quantity - ready} para montar` };
  }
  const threshold = Number(item.low_stock_threshold || item.low_stock_limit || 3);
  if (quantity <= 0) return { label: "Esgotado", tone: "stock-out", text: "Esgotado · 0 unidades" };
  if (quantity <= threshold) return { label: "Baixo estoque", tone: "stock-low", text: `Baixo estoque · ${quantity} ${quantity === 1 ? "unidade" : "unidades"}` };
  return { label: "Disponível", tone: "stock-ok", text: `Disponível · ${quantity} ${quantity === 1 ? "unidade" : "unidades"}` };
}

/** @param {{ label?: React.ReactNode, value?: any, selectedVariantId?: any, onChange?: (value: any) => any, onSelect?: (item: any, variant?: any) => any, onQueryChange?: (query: string) => void, options?: any[], placeholder?: string, emptyLabel?: string, required?: boolean, loading?: boolean, includeAssembly?: boolean, showVariants?: boolean, allowUnavailable?: boolean, getLabel?: (item: any) => any, getMeta?: (item: any) => any, isDisabled?: (item: any) => boolean }} props */
export function SmartCombobox({ label, value, selectedVariantId, onChange, onSelect, onQueryChange, options = [], placeholder = "Buscar joia, SKU ou medida", emptyLabel = "Nenhuma joia encontrada", required = false, loading = false, includeAssembly = false, showVariants = false, allowUnavailable = false, getLabel = (item) => elegantProductName(item.name), getMeta, isDisabled = (item) => stock(item) <= 0 }) {
  const id = useId();
  const root = useRef(null);
  const list = useRef(null);

  const [filterPortal,setFilterPortal]=useState(null);
  const bindList=useCallback(node=>{list.current=node;setFilterPortal(node);},[]);
  const sheetInput = useRef(null);
  const triggerInput = useRef(null);
  // Esc devolve o foco ao campo sem reabrir a lista no onFocus.
  const keepClosedOnFocus = useRef(false);
  // Dentro de um modal a lista monta no próprio diálogo (foco e ponteiro
  // ficam presos lá pelo Radix); fora, no body.
  const modal = useModal();
  const portalTarget = modal?.floatingContainer || (typeof document !== "undefined" ? document.body : null);
  const selected = options.find((item) => String(item.id) === String(value));
  const selectedLabel = selected ? getLabel(selected) : "";
  const [query, setQuery] = useState(selectedLabel);
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const [visible, setVisible] = useState(PAGE_SIZE);
  const [popupStyle, setPopupStyle] = useState({});
  const [filters, setFilters] = useState(/** @type {Record<string, string>} */ ({}));
  const [advanced, setAdvanced] = useState(false);


  useEffect(() => { if (!open) setQuery(selectedLabel); }, [open, selectedLabel]);
  useEffect(() => { onQueryChange?.(open ? query : ""); }, [onQueryChange, open, query]);
  // Cada termo novo recomeça a paginação e o destaque do topo da lista.
  // biome-ignore lint/correctness/useExhaustiveDependencies: query/filter changes intentionally reset pagination and keyboard focus.
  useEffect(() => { setVisible(PAGE_SIZE); setActive(0); }, [query, filters]);
  // A busca mora no topo da lista, antes dos filtros, no celular e no
  // computador: a lista pode cobrir o campo original (folha inferior no
  // celular; perto do rodapé da tela no computador), e quem digita precisa
  // ver o que digita.
  useEffect(() => {
    if (!open) return undefined;
    const timer = window.setTimeout(() => sheetInput.current?.focus({ preventScroll: true }), 30);
    return () => window.clearTimeout(timer);
  }, [open]);
  useEffect(() => {
    // A lista mora num portal em document.body: um toque nela também está
    // "fora" do campo, mas não pode fechar a lista antes de o clique chegar
    // à opção — era isso que impedia escolher a joia com o mouse ou o dedo.
    const close = (event) => {
      if (event.composedPath?.().includes(list.current) || root.current?.contains(event.target) || list.current?.contains(event.target)) return;
      setOpen(false);
    };
    document.addEventListener("pointerdown", close,true);
    return () => document.removeEventListener("pointerdown", close,true);
  }, []);

  useEffect(() => {
    if (!open || !root.current) return undefined;
    const updatePosition = () => {
      const viewportWidth = window.innerWidth;
      const viewportHeight = window.innerHeight;
      // No celular a lista vira uma folha inferior controlada pelo CSS; medidas
      // em linha aqui venciam a regra e empurravam a lista para fora da tela.
      if (viewportWidth <= MOBILE_SHEET_MAX_WIDTH) { setPopupStyle({}); return; }
      const rect = root.current.getBoundingClientRect();
      const minWidth = Math.max(420, Math.min(rect.width, 520));
      const width = Math.min(minWidth, Math.max(420, viewportWidth - 16));
      // Na área de trabalho do agendamento (modal `workspace`, tela quase
      // inteira) a lista de joias pode ser bem mais alta: mostra mais opções
      // sem rolar. Nos demais modais segue o teto de 520px.
      const inWorkspace = Boolean(root.current.closest(".modal-workspace"));
      const cap = inWorkspace ? 720 : 520;
      const left = Math.min(Math.max(rect.left, 8), Math.max(8, viewportWidth - width - 8));
      const sizing = { left: `${left}px`, width: `${width}px`, maxWidth: `${Math.max(420, Math.min(viewportWidth - 16, 520))}px` };
      const spaceBelow = viewportHeight - rect.bottom - 16;
      const spaceAbove = rect.top - 16;
      // Abaixo do campo quando cabe; acima quando o espaço lá é maior (campo
      // perto do rodapé); só em tela muito baixa a lista sobrepõe o campo.
      if (spaceBelow >= 360 || (spaceBelow >= spaceAbove && spaceBelow >= 300)) {
        setPopupStyle({ ...sizing, top: `${rect.bottom + 8}px`, maxHeight: `${Math.min(cap, spaceBelow)}px` });
      } else if (spaceAbove > spaceBelow && spaceAbove >= 300) {
        setPopupStyle({ ...sizing, bottom: `${viewportHeight - rect.top + 8}px`, maxHeight: `${Math.min(cap, spaceAbove)}px` });
      } else {
        const maxHeight = Math.min(cap, Math.max(300, viewportHeight - 16));
        setPopupStyle({ ...sizing, top: `${Math.max(8, viewportHeight - maxHeight - 8)}px`, maxHeight: `${maxHeight}px` });
      }
    };
    updatePosition();
    window.addEventListener("resize", updatePosition);
    window.addEventListener("scroll", updatePosition, true);
    return () => {
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition, true);
    };
  }, [open]);

  const index = useMemo(() => indexJewelry(options), [options]);
  const filterValues = useMemo(() => Object.fromEntries(jewelryFilters.map(([key]) => [
    key, [...new Set(index.map((row) => row.criteria[key]).filter(Boolean))].sort((a,b) => a.localeCompare(b, "pt-BR", { numeric: true })),
  ])), [index]);
  const matches = useMemo(() =>
    matchJewelry(index, query, filters, (row) => stock(row.variant || row.item, includeAssembly) > 0, showVariants, showVariants ? index.length : MAX_RESULTS),
    [index, query, filters, includeAssembly, showVariants],
  );
  const visibleFilters = advanced ? jewelryFilters : jewelryFilters.slice(0, 3);
  const products = new Map();
  for(const row of matches){
    const key=String(row.item.id);
    if(!products.has(key)) products.set(key,[]);
    products.get(key).push(row);
  }
  const filtered = [...products.values()].slice(0,visible).flat();

  function optionDisabled(row) {
    return row.item.status === "arquivado" || isDisabled(row.item) || Boolean(row.variant && !allowUnavailable && stock(row.variant, includeAssembly) <= 0);
  }

  function select(row) {
    if (optionDisabled(row)) return;
    onChange?.(String(row.item.id));
    if (row.variant) onSelect?.(row.item, row.variant);
    else onSelect?.(row.item);
    setQuery(getLabel(row.item));
    setOpen(false);
  }

  // Só impede o campo de perder o foco no clique do mouse. Não cancela o
  // pointerdown: em telas de toque isso engolia o clique seguinte, e a joia
  // não era escolhida.
  function keepFocusOnPress(event) {
    event.preventDefault();
  }

  function selectOnClick(event, item) {
    event.preventDefault();
    event.stopPropagation();
    select(item);
  }

  function keyDown(event) {
    if (event.key === "Escape") {
      setOpen(false);
      keepClosedOnFocus.current = true;
      triggerInput.current?.focus({ preventScroll: true });
      keepClosedOnFocus.current = false;
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault(); setOpen(true);
      setActive((current) => Math.max(0, Math.min(filtered.length - 1, current + (event.key === "ArrowDown" ? 1 : -1))));
    }
    if (event.key === "Enter" && open) { event.preventDefault();
      if (filtered[active]) select(filtered[active]); }
  }

  return (
    <div className="smart-combobox" ref={root}>
      <label htmlFor={id} className="smart-combobox-label">{label}</label>
      <span className="smart-combobox-input" aria-busy={loading}>
        <Search size={16} className="smart-combobox-search-icon" />
        <input ref={triggerInput} id={id} role="combobox" aria-expanded={open} aria-controls={`${id}-list`} aria-autocomplete="list" aria-activedescendant={open && filtered[active] ? `${id}-option-${filtered[active].key}` : undefined} required={required} value={query} placeholder={placeholder} onFocus={() => { if (!keepClosedOnFocus.current) setOpen(true); }} onChange={(event) => { setQuery(event.target.value); if(sheetInput.current) sheetInput.current.value=event.target.value; setOpen(true); }} onKeyDown={keyDown} />
        {loading ? (
          <LoaderCircle className="smart-combobox-spinner" size={16} aria-label="Carregando" />
        ) : value || query ? (
          <button type="button" aria-label="Limpar seleção" onClick={() => { onChange?.(""); setQuery(""); if(sheetInput.current) sheetInput.current.value=""; setOpen(true); }}><X size={15} /></button>
        ) : (
          <button type="button" aria-label="Abrir lista" tabIndex={-1} className="smart-combobox-chevron-button" onClick={() => setOpen(true)}><ChevronDown size={15} /></button>
        )}
      </span>
      {open && portalTarget && createPortal(
        <div className="smart-combobox-list" style={popupStyle} ref={bindList} data-modal-floating="">
          <div className="smart-combobox-mobile-head">
            <div className="smart-combobox-mobile-title"><strong>{label}</strong><button type="button" aria-label="Fechar" onClick={() => setOpen(false)}><X size={20} /></button></div>
            <span className="smart-combobox-mobile-search">
              <Search size={16} aria-hidden="true" />
              <input ref={sheetInput} defaultValue={query} placeholder={placeholder} aria-label={`Buscar ${typeof label === "string" ? label.toLowerCase() : "item"}`} onChange={(event) => setQuery(event.target.value)} onKeyDown={keyDown} />
            </span>
            </div>
            <div className="smart-combobox-filters" aria-label="Filtros de joias">
              {visibleFilters.map(([key, title]) => (
                <Select
                  key={key}
                  label={title}
                  portalContainer={filterPortal}
                  value={filters[key] || ""}
                  onChange={(value) => setFilters((current) => ({ ...current, [key]: value }))}
                >
                  <option value="">Todas</option>
                  {filterValues[key]
                    .map((value) => (
                      <option key={value} value={value}>
                        {value}
                      </option>
                    ))}
                </Select>
              ))}
              <Select
                label="Estoque"
                portalContainer={filterPortal}
                value={filters.stock || ""}
                onChange={(value) => setFilters((current) => ({ ...current, stock: value }))}
              >
                <option value="">Todos</option>
                <option value="available">Com estoque</option>
                <option value="out">Esgotado</option>
              </Select>
              <button type="button" aria-expanded={advanced} onClick={() => setAdvanced((current) => !current)}>
                {advanced ? "Menos filtros" : "Mais filtros"}
              </button>
              {Object.values(filters).some(Boolean) && (
                <button type="button" onClick={() => setFilters({})}>
                  Limpar filtros
                </button>
              )}
            </div>
          <p className="smart-combobox-status" aria-live="polite">{loading ? "Buscando joias…" : `${products.size} resultado${products.size === 1 ? "" : "s"} ${products.size===1?"disponível":"disponíveis"}`}</p>
            <div
              className="smart-combobox-results"
              id={`${id}-list`}
              role="listbox"
              aria-label={typeof label === "string" ? label : "Joias"}
            >
              {loading ? (
                <p className="smart-combobox-empty"><LoaderCircle className="smart-combobox-spinner" size={18} /> Buscando joias…</p>
              ) : filtered.length ? (
                filtered.map((row, index) => {
                  const { item, variant } = row;
                  const disabled = optionDisabled(row);
                  const status = stockStatus(variant || item, includeAssembly);
                  const quantity = stock(variant || item);
                  const meta = variant ? defaultMeta({ ...item, ...variant }) : getMeta?.(item) || defaultMeta(item);
                  const displayMeta = [meta, compactMeasure(variant || item)].filter(Boolean).join(" • ");
                  const labelText = getLabel(item) || "Joia sem nome";
                  return (
                    <button id={`${id}-option-${row.key}`} type="button" role="option"
                      aria-selected={String(item.id) === String(value) && (!showVariants || !variant || String(variant.id) === String(selectedVariantId))} disabled={disabled}
                      className={index === active ? "active" : ""} key={row.key}
                      onMouseEnter={() => setActive(index)} onMouseDown={keepFocusOnPress}
                      onClick={(event) => selectOnClick(event, row)}>
                      <JewelryThumbnail item={item} variant={variant} label={labelText} />
                      <span className="smart-combobox-copy">
                        {filtered[index-1]?.item.id!==item.id ? <strong>{labelText}</strong> : <span className="sr-only">{labelText}</span>}
                        {variant && <small>{variant.variation_name || variant.sku}</small>}
                        {displayMeta && <small>{displayMeta}</small>}
                        <small className="smart-combobox-sku">SKU: {variant?.sku || item.sku || "não informado"}</small>
                      </span>
                      <span className="smart-combobox-values">
                        <strong>{price(variant || item)}</strong>
                        <small className="smart-combobox-stock-meta">Estoque: {quantity} {quantity === 1 ? "unidade" : "unidades"}</small>
                        <span className={`smart-combobox-stock ${status.tone}`}>{status.text}</span>
                      </span>
                    </button>
                  );
                })
              ) : (
                <p className="smart-combobox-empty">{emptyLabel}</p>
              )}
            </div>
            {visible < products.size && (
              <button type="button" className="smart-combobox-more" onClick={() => setVisible((count) => Math.min(count + PAGE_SIZE, products.size))}>Mostrar mais resultados</button>
            )}
          {!showVariants && matches.length === MAX_RESULTS && visible >= MAX_RESULTS && (
              <p className="smart-combobox-hint">Refine a busca para ver outros resultados.</p>
            )}
        </div>,
          portalTarget,
        )}
    </div>
  );
}

// Feature extraída de main.jsx durante a modularização. Comportamento preservado.
import { useEffect, useState } from "react";
import { CheckCircle2, ImageIcon, LayoutGrid, ListFilter, Pencil, SlidersHorizontal, Table2, Trash2 } from "lucide-react";
import { Button, Input, Metric, Select, StatusBadge, Switch, Tabs, Textarea } from "../../components/common/Ui";
import { Modal, CrudHeader, RowActions, ConfirmDeleteModal } from "../../components/common/Crud";
import { DataView } from "../../components/common/DataView";
import { CollapsibleIndicators } from "../../components/common/CollapsibleIndicators";
import { asArray, asObject, formatDate, removeAccents } from "../../lib/utils";
import { apiFetch, readStoredSession, useApiInvalidate, useFetch } from "../../lib/api";
import { can } from "../../lib/permissions";
import { useDebouncedValue } from "../../lib/smartSearch";
import { ANODIZATION_COLOR_OPTIONS, JEWELRY_CATEGORY_OPTIONS, JEWELRY_LENGTH_OPTIONS, JEWELRY_THICKNESS_OPTIONS, JEWELRY_THREAD_OPTIONS, PRICE_MULTIPLIER_OPTIONS, PRICE_ROUNDING_OPTIONS, calculateVariantPricing, centsToMoney, defaultJewelry, defaultJewelryVariant, normalizeJewelryForm, parseGalleryUrls } from "../../lib/defaultForms";
import { catalogFilterOptions, cleanDisplayText, elegantProductName, splitColorOptions } from "../../features/catalog/catalogUtils";
import { catalogImageUrl, currency, inventoryStatusClass, inventoryStatusLabel, inventoryStockState, jewelrySkuBase } from "../../features/shared/helpers";
import { CatalogCustomization } from "../../pages/CatalogCustomization";
import { JewelryCompositionEditor, JewelryCompositionWorkspace } from "./JewelryCompositions";
import { SmartCombobox } from "../../components/common/SmartCombobox";

function normalizeManagedCategory(item = {}, index = 0) {
  const name = String(item.name ?? item.nome ?? item.category_name ?? item.category ?? "").trim();
  const statusText = String(item.status || "").toLowerCase();
  const isActive = item.is_active ?? item.active ?? (statusText === "inativa" ? 0 : 1);
  const productCount = item.product_count ?? item.productsCount ?? item.total_products ?? item.products_count ?? 0;
  const variantCount = item.variant_count ?? item.variantsCount ?? item.total_variants ?? 0;
  return {
    ...item,
    id: item.id ?? null,
    row_key: item.id ? `category-${item.id}` : `category-name-${removeAccents(name.toLowerCase())}-${index}`,
    type: item.type || "category",
    name,
    description: item.description || "",
    is_active: Number(isActive ?? 1) ? 1 : 0,
    status_label: Number(isActive ?? 1) ? "Ativa" : "Inativa",
    product_count: Number(productCount || 0),
    variant_count: Number(variantCount || 0),
    virtual: Boolean(item.virtual || !item.id)
  };
}

// O `Input` de Ui.jsx é compartilhado com outras telas e não repassa
// `placeholder` — o exemplo de preenchimento sumia sem aviso. Aqui o campo é
// escrito à mão para preservar a dica.
/** @param {{ label?: React.ReactNode, value?: any, onChange?: (value: any) => any, placeholder?: string, type?: string, required?: boolean }} props */
function HintedInput({ label, value, onChange, placeholder, type = "text", required }) {
  return (
    <label>
      {label}
      <input
        type={type}
        value={value ?? ""}
        required={required}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
    </label>
  );
}

export function CatalogWorkspace({ area = "catalogo", initialTab = "produtos", onNavigate }) {
  if (area === "catalogo") return <CatalogCustomization onNavigate={onNavigate} />;
  return <Inventory2 initialTab={initialTab} />;
}

export function InventoryMaterialsWorkspace() {
  return <Inventory2 initialTab="materiais" />;
}

export function JewelryCards({ items, onOpen, onEdit, onMovement, onArchive, onDelete }) {
  const safeItems = asArray(items);
  return (
    <div className="inventory-product-list">
      {safeItems.map((item) => (
        <article
          className="inventory-product-row clickable"
          key={item.id}
          role="button"
          tabIndex={0}
          onClick={() => onOpen?.(item)}
          onKeyDown={(event) => {
            if (event.key === "Enter" || event.key === " ") onOpen?.(item);
          }}
        >
          <img src={catalogImageUrl(item.photo_url)} alt={elegantProductName(item.name)} />
          <div>
            <StatusBadge status={inventoryStatusLabel(item)} className={`pill ${inventoryStatusClass(item)}`} />
            <h2>{elegantProductName(item.name)}</h2>
            <p>{[item.category, item.subcategory].map(cleanDisplayText).filter(Boolean).join(" · ")}</p>
            <div className="inventory-inline-meta">
              <span className="stock-chip">{item.quantity} em estoque</span>
              <span className="inventory-visual-tag">{item.variant_count || item.variants?.length || 0} variações</span>
              <strong>A partir de {currency.format(item.sale_value || 0)}</strong>
            </div>
            <div className="card-actions" onClick={(event) => event.stopPropagation()}>
              <RowActions actions={[
                onMovement ? { label: "Entrada", onClick: () => onMovement(item, "Entrada") } : null,
                onMovement ? { label: "Saída", onClick: () => onMovement(item, "Saída") } : null,
                { label: "Editar", onClick: () => onEdit(item) },
                onArchive ? { label: item.status === "arquivado" ? "Ativar" : "Desativar", onClick: () => onArchive(item) } : null,
                onDelete ? { label: "Excluir permanentemente", onClick: () => onDelete(item), danger: true } : null
              ]} />
            </div>
          </div>
        </article>
      ))}
    </div>
  );
}

export function Inventory2({ initialTab = "produtos" }) {
  const canCreate = can(readStoredSession()?.user || {}, "inventory.create");
  const inventoryWorkspace = initialTab !== "produtos";
  const [view, setView] = useState("table");
  const [sectionTab, setSectionTab] = useState(initialTab);
  const [inventoryMode] = useState("internal");
  const [editingJewelry, setEditingJewelry] = useState(null);
  const [movementTarget, setMovementTarget] = useState(null);
  const [filters, setFilters] = useState({ search: "", category: "", subcategory: "", material: "", color: "", size: "", thickness: "", length: "", diameter: "", thread_type: "", supplier: "", physical_location: "", status: "" });
  const [statusTab, setStatusTab] = useState("todos");
  const [badgeTab, setBadgeTab] = useState("todos");
  const [showEditor, setShowEditor] = useState(false);
  const [deleting, setDeleting] = useState(null);
  const [actionError, setActionError] = useState("");
  const canEdit = can(readStoredSession()?.user || {}, "inventory.edit");
  const canDelete = can(readStoredSession()?.user || {}, "inventory.delete");
  const { data: options } = useFetch("/options");
  const { data: intelligence } = useFetch("/inventory/intelligence?days=90");
  const { data: inventorySuggestions } = useFetch("/inventory/suggestions");
  const { data: inventoryLots } = useFetch("/inventory/lots");
  const { data: inventoryMovements } = useFetch("/inventory/movements");
  const { data: inventoryKits } = useFetch("/inventory/kits");
  const debouncedSearch = useDebouncedValue(filters.search);
  const { status: _statusFilter, ...queryFilters } = filters;
  queryFilters.search = debouncedSearch;
  const query = new URLSearchParams(Object.fromEntries(Object.entries(queryFilters).filter(([, value]) => value))).toString();
  const { data } = useFetch(`/jewelry?${query}`);
  // Movimentar estoque muda a lista sob qualquer filtro, o extrato do item, a
  // inteligência de estoque e os alertas do painel — invalidar só a consulta
  // atual deixava o resto exibindo o saldo anterior.
  const invalidate = useApiInvalidate();
  const refreshJewelry = () => invalidate("/jewelry", "/inventory", "/options", "/dashboard");
  const refreshOptions = () => invalidate("/options");
  const refreshIntelligence = () => invalidate("/inventory/intelligence");
  const refreshSuggestions = () => invalidate("/inventory/suggestions");
  const apiItems = asArray(data);
  const items = apiItems;
  const safeOptions = asObject(options);
  const rawInventoryOptions = asObject(safeOptions.inventoryOptions);
  const categoryManagement = asArray(safeOptions.categoryManagement).map(normalizeManagedCategory).filter((item) => item.name);
  const categoryOptions = [
    ...new Set([
      ...categoryManagement.filter((item) => Number(item.is_active ?? 1)).map((item) => item.name),
      ...asArray(rawInventoryOptions.category).filter((item) => Number(item.is_active ?? 1)).map((item) => item.name),
      ...JEWELRY_CATEGORY_OPTIONS
    ].filter(Boolean))
  ];
  const inventoryOptions = {
    category: asArray(rawInventoryOptions.category),
    size: asArray(rawInventoryOptions.size),
    thickness: asArray(rawInventoryOptions.thickness)
  };
const optionJewelry = asArray(safeOptions.jewelry);
const safeOptionJewelry = asArray(optionJewelry);
const inventoryJewelry = asArray(safeOptions.inventoryJewelry || []);
const catalogJewelry = asArray(safeOptions.catalogJewelry || []);
const safeInventoryJewelry = asArray(inventoryJewelry);
const safeCatalogJewelry = asArray(catalogJewelry);

const fallbackJewelry = [...safeInventoryJewelry, ...safeCatalogJewelry];
const allJewelry = safeOptionJewelry.length
    ? safeOptionJewelry
    : fallbackJewelry.length
      ? fallbackJewelry
      : items;

const allVariants = asArray(allJewelry).flatMap((item) =>
  asArray(item?.variants)
);
  const variantOptions = (field) => [...new Set(allVariants.map((variant) => variant[field]).filter(Boolean))].sort();
  const productFilters = [
    { key: "category", label: "Categoria", type: "select", options: catalogFilterOptions(allJewelry).categories },
    { key: "status", label: "Status do estoque", type: "select", options: [{ value: "ativos", label: "Ativos" }, { value: "inativos", label: "Inativos" }, { value: "critico", label: "Crítico" }, { value: "baixo", label: "Baixo estoque" }, { value: "esgotados", label: "Esgotados" }] },
    ...[["material", "Material"], ["color", "Observação de cor"], ["thread_type", "Tipo de rosca"], ["thickness", "Espessura"], ["length", "Comprimento"], ["diameter", "Diâmetro"], ["supplier", "Fornecedor"]].map(([key, label]) => ({ key, label, type: "select", options: variantOptions(key) }))
  ];
  const productFilterValues = Object.fromEntries(Object.entries(filters).filter(([key]) => key !== "search"));
  const changeProductFilters = (nextFilters) => setFilters((current) => ({
    ...current,
    category: "", status: "", material: "", color: "", thread_type: "", thickness: "", length: "", diameter: "", supplier: "",
    ...nextFilters,
    search: current.search
  }));
  const filteredItems = items.filter((item) => {
    if (inventoryMode === "virtual") {
      if (badgeTab === "todos") return true;
      if (badgeTab === "lancamentos") return Boolean(Number(item.is_new));
      if (badgeTab === "promocoes") return Boolean(Number(item.is_promotion));
      if (badgeTab === "mais-desejados") return Boolean(Number(item.is_most_wanted));
      if (badgeTab === "ultimas-unidades") return Boolean(Number(item.is_last_units));
      if (badgeTab === "destaques") return Boolean(Number(item.is_featured));
      return true;
    }
    const effectiveStatus = statusTab !== "todos" ? statusTab : filters.status;
    if (!effectiveStatus || effectiveStatus === "todos") return true;
    if (effectiveStatus === "ativos") return ["active", "low-stock"].includes(inventoryStockState(item));
    if (effectiveStatus === "inativos") return inventoryStockState(item) === "inactive";
    if (effectiveStatus === "critico" || effectiveStatus === "crítico") return inventoryStockState(item) === "critical";
    if (effectiveStatus === "baixo") return inventoryStockState(item) === "low-stock";
    if (effectiveStatus === "esgotados" || effectiveStatus === "esgotado") return inventoryStockState(item) === "sold-out";
    return true;
  });
  const displayItems = filteredItems.filter((item) => inventoryMode === "virtual" ? Boolean(Number(item.is_catalog_active)) && Boolean(Number(item.is_published)) && Boolean(Number(item.virtual_store_active)
  ) : true);
  const sectionItems = sectionTab === "vendaveis"
    ? displayItems.filter((item) => Boolean(Number(item.can_sell)))
    : sectionTab === "materiais"
      ? displayItems.filter((item) => Boolean(Number(item.can_use_in_service)))
      : displayItems;
  const stockSummary = {
    totalProducts: allJewelry.length,
    totalPieces: allJewelry.reduce((sum, item) => sum + Number(item.quantity || 0), 0),
    active: allJewelry.filter((item) => ["active", "low-stock"].includes(inventoryStockState(item))).length,
    critical: allJewelry.filter((item) => inventoryStockState(item) === "critical").length,
    soldOut: allJewelry.filter((item) => inventoryStockState(item) === "sold-out").length,
    invested: allJewelry.reduce((sum, item) => sum + Number(item.cost_value || 0) * Number(item.quantity || 0), 0),
    potential: allJewelry.reduce((sum, item) => sum + Number(item.sale_value || 0) * Number(item.quantity || 0), 0)
  };
  const allTabs = [
    { id: "todos", label: "Todos os itens", icon: Table2 },
    { id: "vendaveis", label: "Produtos para venda", icon: LayoutGrid },
    { id: "materiais", label: "Materiais de procedimento", icon: ListFilter },
    { id: "kits", label: "Kits de consumo", icon: ListFilter },
    { id: "composicoes", label: "Composições", icon: LayoutGrid },
    { id: "lotes", label: "Lotes e validades", icon: CheckCircle2 },
    { id: "movimentacoes", label: "Movimentações", icon: Table2 },
    { id: "inteligencia", label: "Inteligência", icon: SlidersHorizontal }
  ];
  useEffect(() => setSectionTab(initialTab), [initialTab]);

  useEffect(() => {
    setStatusTab("todos");
    setBadgeTab("todos");
  }, [inventoryMode]);

  async function archiveJewelry(item) {
    setActionError("");
    try {
    const response = await apiFetch(`/jewelry/${item.id}/status`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ is_active: item.status === "arquivado" })
    });
    if (response.ok) {
      refreshJewelry();
      refreshOptions();
    } else {
      setActionError((await response.json().catch(() => ({}))).error || "Não foi possível alterar o status.");
    }
    } catch {
      setActionError("Não foi possível alterar o status. Tente novamente.");
    }
  }

  async function deleteJewelry() {
    setActionError("");
    try {
      const response = await apiFetch(`/jewelry/${deleting.id}`, { method: "DELETE" });
      if (!response.ok) return setActionError((await response.json().catch(() => ({}))).error || "Não foi possível excluir o produto.");
      setDeleting(null);
      refreshJewelry();
      refreshOptions();
    } catch {
      setActionError("Não foi possível excluir o produto. Tente novamente.");
    }
  }

  function confirmProductDeletion(item) {
    setActionError("");
    setDeleting(item);
  }

  function openMovement(item, movement_type) {
    setMovementTarget({ ...item, movement_type });
  }

  async function handleMovementSave(payload) {
    if (!movementTarget) return;
    const selectedVariantId = payload.variant_id || movementTarget.variants?.[0]?.id;
    const endpoint = selectedVariantId
      ? `/jewelry/${movementTarget.id}/variants/${selectedVariantId}/movements`
      : `/jewelry/${movementTarget.id}/movements`;
    const response = await apiFetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    if (response.ok) {
      setMovementTarget(null);
      refreshJewelry();
      refreshOptions();
    }
  }

  function openProduct(item) {
    setEditingJewelry(item);
    setShowEditor(true);
  }

  function openNewProduct() {
    setEditingJewelry(null);
    setShowEditor(true);
    if (!inventoryWorkspace) setSectionTab("produtos");
  }

  function closeProduct({ keepCategory = true } = {}) {
    const category = editingJewelry?.category;
    setEditingJewelry(null);
    setShowEditor(false);
    if (keepCategory && category) {
      setFilters((current) => ({ ...current, category }));
    }
  }

  return (
    <section className="inventory-studio">
      {actionError && !deleting && <p role="alert" className="form-error">{actionError}</p>}
      <ConfirmDeleteModal open={Boolean(deleting)} onClose={() => setDeleting(null)} onConfirm={deleteJewelry} message={<>Excluir permanentemente {deleting?.name}? Esta ação não pode ser desfeita. Produtos com histórico precisam ser desativados.{actionError && <span role="alert" className="form-error">{actionError}</span>}</>} />
      <div className="inventory-main">
        {(inventoryWorkspace || sectionTab === "produtos") && (
          <div className="panel products-crud-header">
            {inventoryWorkspace ? (
              <CrudHeader title="Itens de estoque" subtitle="Uma única origem para produtos, materiais, saldos, custos e movimentações." actions={[{ label: "Categorias", icon: ListFilter, onClick: () => setSectionTab("categorias") }]} actionLabel={sectionTab === "materiais" ? "Novo material" : "Novo item"} onAction={canCreate ? openNewProduct : undefined} />
            ) : (
              <CrudHeader
                title="Produtos"
                subtitle="Cadastre joias, preços e categorias do catálogo."
                actions={[
                  { label: "Categorias", icon: ListFilter, onClick: () => setSectionTab("categorias") },
                  { label: "Visualizar em cards", icon: LayoutGrid, onClick: () => setView("cards") },
                  { label: "Visualizar em tabela", icon: Table2, onClick: () => setView("table") }
                ]}
                actionLabel="Novo produto"
                onAction={openNewProduct}
              />
            )}
          </div>
        )}

        {inventoryWorkspace && (
          <Tabs value={sectionTab} onValueChange={setSectionTab}>
            <Tabs.List className="inventory-module-tabs" aria-label="Áreas de estoque">
              {allTabs.map(({ id, label, icon: Icon }) => (
                <Tabs.Trigger key={id} value={id}>
                  <Icon size={16} />
                  <span>{label}</span>
                </Tabs.Trigger>
              ))}
            </Tabs.List>
          </Tabs>
        )}

        <div className="inventory-panel-shell">
          {["produtos", "todos", "vendaveis", "materiais"].includes(sectionTab) && (
            <>
              {view === "cards" ? (
                <JewelryCards items={sectionItems} onOpen={openProduct} onEdit={openProduct} onMovement={openMovement} onArchive={canEdit ? archiveJewelry : undefined} onDelete={canDelete ? confirmProductDeletion : undefined} />
              ) : (
                <JewelryTable
                  items={sectionItems}
                  search={filters.search}
                  onSearchChange={(search) => setFilters((current) => ({ ...current, search }))}
                  filters={productFilters}
                  filterValues={productFilterValues}
                  onFilterChange={changeProductFilters}
                  onOpen={openProduct}
                  onEdit={openProduct}
                  onMovement={openMovement}
                  onArchive={canEdit ? archiveJewelry : undefined}
                  onDelete={canDelete ? confirmProductDeletion : undefined}
                />
              )}
            </>
          )}

          {sectionTab === "lotes" && (
            <DataView rows={asArray(inventoryLots)} defaultSort={{ key: "expiry_date", dir: "asc" }} searchPlaceholder="Buscar item, SKU ou lote" columns={[
              { key: "item_name", label: "Item" },
              { key: "batch_code", label: "Lote", render: (item) => item.batch_code || "Sem código" },
              { key: "expiry_date", label: "Validade", render: (item) => (item.expiry_date ? formatDate(item.expiry_date) : "Sem validade"),
                },
              { key: "remaining_quantity", label: "Saldo do lote", render: (item) => `${item.remaining_quantity} ${item.stock_unit || "un"}` },
              { key: "unit_cost", label: "Custo", render: (item) => item.unit_cost == null ? "—" : currency.format(item.unit_cost) }
            ]} empty="Nenhum item controla lote ou validade." />
          )}

          {sectionTab === "movimentacoes" && (
            <DataView rows={asArray(inventoryMovements)} defaultSort={{ key: "movement_date", dir: "desc" }} searchPlaceholder="Buscar item, SKU ou movimentação" columns={[
              { key: "movement_date", label: "Data", render: (item) => formatDate(item.movement_date) },
              { key: "item_name", label: "Item" },
              { key: "movement_type", label: "Movimento" },
              { key: "quantity", label: "Quantidade" },
              { key: "notes", label: "Origem / observação", render: (item) => item.notes || "—" }
            ]} empty="Nenhuma movimentação registrada." />
          )}

          {sectionTab === "composicoes" && <JewelryCompositionWorkspace onEdit={openProduct} />}

          {sectionTab === "kits" && (
            <div className="inventory-section-card">
              <h2>Kits de consumo por procedimento</h2>
              <p>
                Edite a composição em Configurações da agenda → Procedimentos. A disponibilidade usa o material
                limitante e desconta reservas.
              </p>
              <DataView
                rows={asArray(inventoryKits)}
                columns={[
                  { key: "name", label: "Kit" },
                  { key: "service_name", label: "Procedimento" },
                  { key: "components", label: "Componentes" },
                  {
                    key: "available_kits",
                    label: "Kits completos",
                    render: (item) => item.available_kits ?? "Sem limite por estoque",
                  },
                  {
                    key: "cost_value",
                    label: "Custo estimado",
                    render: (item) => (item.cost_value == null ? "—" : currency.format(item.cost_value)),
                  },
                ]}
                empty="Cadastre materiais no kit de um procedimento para acompanhar a disponibilidade."
              />
            </div>
          )}
          {sectionTab === "categorias" && (
            <CategoryManager
              categories={categoryManagement}
              headerActions={[{ label: "Produtos", icon: LayoutGrid, onClick: () => setSectionTab("produtos") }]}
              onChanged={() => { refreshOptions(); refreshJewelry(); }}
            />
          )}

          {sectionTab === "unidades" && (
            <div className="inventory-section-card">
              <div className="panel-heading">
                <div>
                  <h2>Unidades e visão rápida</h2>
                  <span>Resumo por peça com foco no que importa primeiro.</span>
                </div>
              </div>
              <CollapsibleIndicators screenId="inventory-units"><div className="inventory-summary-grid compact">
                <Metric label="Total de peças" value={String(stockSummary.totalPieces)} />
                <Metric label="Total de produtos" value={String(stockSummary.totalProducts)} />
                <Metric label="Críticas" value={String(stockSummary.critical)} />
                <Metric label="Esgotados" value={String(stockSummary.soldOut)} />
                <Metric label="Valor investido" value={currency.format(stockSummary.invested)} />
                <Metric label="Venda potencial" value={currency.format(stockSummary.potential)} />
                <Metric label="Lucro potencial" value={currency.format(stockSummary.potential - stockSummary.invested)} />
              </div></CollapsibleIndicators>
              <div className="inventory-quick-flags">
                <span><strong>Visíveis no Catálogo</strong><small>{allJewelry.filter((item) => Boolean(Number(item.is_catalog_active)) && Boolean(Number(item.is_published)) && Boolean(Number(item.virtual_store_active))).length
                    }{" "} peças visíveis na vitrine</small></span>
                <span><strong>Destaques Comerciais</strong><small>Lançamentos, promoções e últimas unidades ficam na Loja Virtual</small></span>
                <span><strong>Alertas</strong><small>Criticidade e reposição continuam no fluxo interno</small></span>
              </div>
              <div className="inventory-mini-list">
                {allJewelry.slice(0, 6).map((item) => (
                  <div key={item.id} className="inventory-mini-row">
                    <img src={catalogImageUrl(item.photo_url)} alt={elegantProductName(item.name)} />
                    <div>
                      <strong>{elegantProductName(item.name)}</strong>
                      <small>{[item.category, item.material].filter(Boolean).join(" · ")}</small>
                    </div>
                    <span>{item.quantity} un</span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {sectionTab === "inteligencia" && (
            <InventoryIntelligence
              data={intelligence}
              suggestions={inventorySuggestions}
              onRefresh={async () => {
                await apiFetch("/inventory/suggestions/refresh", { method: "POST", body: JSON.stringify({}) });
                refreshIntelligence();
                refreshSuggestions();
              }}
              onReview={async (id, status) => {
                await apiFetch(`/inventory/suggestions/${id}`, { method: "PATCH", body: JSON.stringify({ status }) });
                refreshSuggestions();
              }}
            />
          )}
        </div>
      </div>
      {movementTarget && (
        <StockMovementModal item={movementTarget} initialType={movementTarget.movement_type} onClose={() => setMovementTarget(null)} onSave={handleMovementSave} />
      )}
      <Modal
        open={showEditor}
        size="lg"
        title={editingJewelry ? "Editar item de estoque" : "Novo item de estoque"}
        subtitle="Dados, comportamento, variações e saldo na mesma origem."
        onClose={() => closeProduct({ keepCategory: false })}
        footer={
          <>
            <Button variant="secondary" onClick={() => closeProduct({ keepCategory: false })}>Cancelar</Button>
            <Button variant="primary" type="submit" form="jewelry-editor-form">{editingJewelry ? "Salvar item" : "Cadastrar item"}</Button>
          </>
        }
      >
        <JewelryEditor
          materialMode={sectionTab === "materiais"}
          options={inventoryOptions}
          categoryOptions={categoryOptions}
          categories={categoryManagement}
          suppliers={asArray(safeOptions.suppliers)}
          pricingSettings={safeOptions.pricingSettings}
          editing={editingJewelry}
          onMovementOpen={openMovement}
          onSaved={() => { closeProduct({ keepCategory: false }); refreshJewelry(); refreshOptions(); }}
        />
      </Modal>
    </section>
  );
}

function InventoryIntelligence({ data, suggestions, onRefresh, onReview }) {
  const summary = asObject(data?.summary);
  const items = asArray(data?.items);
  const reviews = asArray(suggestions);
  const abcOptions = [...new Set(items.map((item) => item.abc_class).filter(Boolean))].sort();
  const [count, setCount] = useState(null);
  const [countBusy, setCountBusy] = useState(false);
  const [countError, setCountError] = useState("");
  // Concluir o inventário ajusta o saldo de cada joia; ninguém invalidava nada
  // aqui, então a lista continuava com a quantidade antiga até recarregar.
  const invalidate = useApiInvalidate();

  async function createCount() {
    setCountBusy(true);
    setCountError("");
    const response = await apiFetch("/inventory/counts", { method: "POST", body: JSON.stringify({ notes: "Inventário manual" }) });
    const created = await response.json().catch(() => ({}));
    if (response.ok) {
      const detail = await apiFetch(`/inventory/counts/${created.id}`);
      setCount(await detail.json());
    } else {
      setCountError(created.error || "Não foi possível iniciar o inventário.");
    }
    setCountBusy(false);
  }

  function updateCountItem(id, value) {
    setCount((current) => ({
      ...current,
      items: asArray(current?.items).map((item) => (item.id === id ? { ...item, counted_quantity: value } : item)),
    }));
  }

  async function saveCount(complete = false) {
    setCountBusy(true);
    setCountError("");
    const itemsPayload = asArray(count?.items).map((item) => ({ id: item.id, counted_quantity: item.counted_quantity }));
    let response = await apiFetch(`/inventory/counts/${count.id}/items`, { method: "PATCH", body: JSON.stringify({ items: itemsPayload }) });
    if (response.ok && complete) response = await apiFetch(`/inventory/counts/${count.id}/complete`, { method: "POST", body: JSON.stringify({}) });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) setCountError(payload.error || "Não foi possível salvar o inventário.");
    else if (complete) {
      setCount(null);
      invalidate("/jewelry", "/inventory", "/dashboard");
    }
    setCountBusy(false);
  }
  return (
    <div className="inventory-section-card stack">
      <div className="panel-heading">
        <div>
          <h2>Previsão e reposição</h2>
          <span>Projeções baseadas nas saídas reais dos últimos {data?.period_days || 90} dias. Nenhum dado é alterado automaticamente.</span>
        </div>
        <div className="form-actions">
          <Button variant="secondary" onClick={createCount} disabled={countBusy}>Iniciar inventário</Button>
          <Button variant="secondary" onClick={onRefresh}>Atualizar sugestões</Button>
        </div>
      </div>
      {countError && <span className="form-error">{countError}</span>}
      <CollapsibleIndicators screenId="inventory-intelligence"><div className="inventory-summary-grid compact">
        <Metric label="Rupturas em até 30 dias" value={String(summary.predicted_stockouts || 0)} />
        <Metric label="Unidades sugeridas" value={String(summary.suggested_units || 0)} />
        <Metric label="Produtos classe A" value={String(summary.class_a || 0)} />
      </div></CollapsibleIndicators>
      <DataView
        rows={items}
        defaultSort={{ key: "suggested_purchase", dir: "desc" }}
        searchPlaceholder="Buscar por produto ou SKU"
        filters={[
          { key: "abc_class", label: "Curva", type: "select", options: abcOptions },
          {
            key: "stockout",
            label: "Ruptura",
            type: "select",
            options: [
              { value: "30", label: "Em até 30 dias" },
              { value: "sem", label: "Sem consumo" }
            ],
            match: (item, value) => value === "sem"
              ? item.days_to_stockout === null
              : item.days_to_stockout !== null && Number(item.days_to_stockout) <= 30
          }
        ]}
        columns={[
          {
            key: "name",
            label: "Produto",
            value: (item) => `${item.name || ""} ${item.sku || ""}`,
            render: (item) => (
              <><strong>{elegantProductName(item.name)}</strong><br /><small>{item.sku || "Sem SKU"}</small></>
            ),
          },
          {
            key: "abc_class",
            label: "Curva",
            value: (item) => item.abc_class || "",
            render: (item) => <StatusBadge status={item.abc_class}>{item.abc_class}</StatusBadge>
          },
          { key: "units_out", label: "Saídas", value: (item) => Number(item.units_out || 0) },
          {
            key: "daily_demand",
            label: "Giro/dia",
            value: (item) => Number(item.daily_demand || 0),
            render: (item) => Number(item.daily_demand || 0).toLocaleString("pt-BR")
          },
          {
            key: "days_to_stockout",
            label: "Ruptura",
            // `null` = sem consumo: o DataView já joga vazios para o fim da ordenação.
            value: (item) => item.days_to_stockout,
            render: (item) => (item.days_to_stockout === null ? "Sem consumo" : `${item.days_to_stockout} dias`),
          },
          {
            key: "suggested_purchase",
            label: "Compra sugerida",
            value: (item) => Number(item.suggested_purchase || 0),
            render: (item) => `${item.suggested_purchase} un.`
          }
        ]}
        empty="Nenhum produto com histórico de saída no período."
      />
      <div className="panel-heading"><h3>Sugestões para revisão</h3><span>Aceitar registra a decisão de compra; não movimenta o estoque.</span></div>
      <div className="cards-grid">
        {reviews.map((item) => (
          <article className="detail-card" key={item.id}>
            <strong>{elegantProductName(item.jewelry_name)}</strong>
            <span>{item.reason}</span>
            <small>Atual: {item.quantity} un. · sugerido: {item.suggested_value} un. · confiança: {" "}
              {Math.round(Number(item.confidence || 0) * 100)}%</small>
            <div className="form-actions">
              <Button variant="primary" onClick={() => onReview(item.id, "accepted")}>Aprovar</Button>
              <Button variant="secondary" onClick={() => onReview(item.id, "rejected")}>Descartar</Button>
            </div>
          </article>
        ))}
        {!reviews.length && (
          <p className="empty-state">Atualize as sugestões para analisar a necessidade de reposição.</p>
        )}
      </div>
      {count && (
        <Modal open title={`Inventário #${count.id}`} subtitle="Informe a quantidade física de cada SKU." size="lg" onClose={() => setCount(null)}
          footer={
            <>
              <Button variant="secondary" onClick={() => saveCount(false)} disabled={countBusy}>Salvar rascunho</Button>
              <Button variant="primary" onClick={() => saveCount(true)} disabled={countBusy}>Concluir e ajustar</Button>
            </>
          }>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Produto/SKU</th><th>Esperado</th><th>Contado</th></tr></thead>
              <tbody>{asArray(count.items).map((item) => (
                <tr key={item.id}>
                  <td><strong>{elegantProductName(item.name)}</strong><br /><small>{item.variation_name || item.sku}</small></td>
                  <td>{item.expected_quantity}</td>
                  <td><input type="number" min="0" value={item.counted_quantity ?? ""} onChange={(event) => updateCountItem(item.id, event.target.value)} /></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </Modal>
      )}
    </div>
  );
}

function ProductGalleryManager({ images = [], productName = "", onChange }) {
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState(null);
  const [url, setUrl] = useState("");
  const [removingIndex, setRemovingIndex] = useState(null);
  const [uploadError, setUploadError] = useState("");
  const safeImages = asArray(images);

  function normalizeList(list) {
    const seen = new Set();
    const normalized = asArray(list)
      .map((image, index) => ({
        image_url: image.image_url || image.url || "",
        alt_text: image.alt_text || productName || "",
        sort_order: index + 1,
        is_primary: Boolean(image.is_primary)
      }))
      .filter((image) => {
        if (!image.image_url || seen.has(image.image_url)) return false;
        seen.add(image.image_url);
        return true;
      })
      .map((image, index) => ({ ...image, sort_order: index + 1 }));
    const primaryIndex = Math.max(0, normalized.findIndex((image) => image.is_primary));
    return normalized.map((image, index) => ({ ...image, is_primary: index === primaryIndex }));
  }

  function emit(list) {
    const normalized = normalizeList(list);
    onChange(normalized.map((image, index) => ({ ...image, sort_order: index + 1 })));
  }

  async function uploadFiles(event) {
    const files = Array.from(event.target.files || []);
    if (!files.length) return;
    setUploadError("");
    setUploading(true);
    try {
      const uploaded = [];
      for (const file of files) {
        if (!["image/jpeg", "image/png", "image/webp"].includes(file.type)) {
          setUploadError("Use imagens JPEG, PNG ou WebP.");
          continue;
        }
        if (file.size > 6 * 1024 * 1024) {
          setUploadError("Cada imagem deve ter no máximo 6 MB.");
          continue;
        }
        const body = new FormData();
        body.append("file", file);
        const response = await apiFetch("/uploads", { method: "POST", body });
        const payload = await response.json().catch(() => ({}));
        if (response.ok && payload.url) uploaded.push({ image_url: payload.url, alt_text: productName });
        else setUploadError(payload.error || "Não foi possível enviar uma das imagens.");
      }
      emit([...safeImages, ...uploaded]);
    } finally {
      setUploading(false);
      event.target.value = "";
    }
  }

  function move(index, direction) {
    const next = [...safeImages];
    const target = index + direction;
    if (target < 0 || target >= next.length) return;
    const [item] = next.splice(index, 1);
    next.splice(target, 0, item);
    emit(next);
  }

  function remove(index) {
    emit(safeImages.filter((_, itemIndex) => itemIndex !== index));
    setRemovingIndex(null);
  }

  function setPrimary(index) {
    emit(safeImages.map((image, itemIndex) => ({ ...image, is_primary: itemIndex === index })));
  }

  function addUrl() {
    const clean = url.trim();
    if (!clean) return;
    emit([...safeImages, { image_url: clean, alt_text: productName }]);
    setUrl("");
  }

  return (
    <section className="product-gallery-manager">
      <div className="product-gallery-head">
        <div>
          <strong>Galeria do produto</strong>
          <small>Adicione várias fotos, escolha a principal e organize a ordem do catálogo.</small>
        </div>
        <label className="secondary-button gallery-upload-button">
          <ImageIcon size={16} />
          Enviar imagens
          <input type="file" accept="image/jpeg,image/png,image/webp" multiple onChange={uploadFiles} />
        </label>
      </div>
      <div className="gallery-url-row">
        <HintedInput label="URL da imagem" value={url} onChange={setUrl} placeholder="https://..." />
        <Button variant="secondary" onClick={addUrl}>Adicionar URL</Button>
      </div>
      {uploading && <small className="form-success">Enviando imagens...</small>}
      {uploadError && <small className="form-error">{uploadError}</small>}
      <div className="product-gallery-grid">
        {safeImages.map((image, index) => (
          <article key={image.id || image.image_url} className={image.is_primary ? "primary" : ""}>
            <button type="button" className="gallery-thumb" onClick={() => setPreview(image.image_url)}>
              <img src={catalogImageUrl(image.image_url)} alt="" />
            </button>
            <div>
              <strong>{image.is_primary ? "Imagem Principal" : "Imagem Secundária"}</strong>
            </div>
            <div className="gallery-actions">
              <Button variant="secondary" onClick={() => setPrimary(index)} disabled={image.is_primary}>{image.is_primary ? "Principal" : "Definir Principal"}</Button>
              <Button variant="secondary" onClick={() => move(index, -1)}>Subir</Button>
              <Button variant="secondary" onClick={() => move(index, 1)}>Descer</Button>
              <Button variant="secondary" className="danger" onClick={() => setRemovingIndex(index)}>Remover</Button>
            </div>
          </article>
        ))}
        {!safeImages.length && (
          <p className="empty-state">Nenhuma imagem cadastrada. O catálogo usará a imagem padrão até você enviar uma foto.</p>
        )}
      </div>
      {preview && (
        <div className="gallery-preview-modal" onClick={() => setPreview(null)}>
          <img src={catalogImageUrl(preview)} alt="Pré-visualização" />
        </div>
      )}
      {/* A galeria vive dentro do formulário da joia: um modal sem campo de
          texto evita que o Enter da confirmação submeta o produto inteiro. */}
      <Modal
        open={removingIndex !== null}
        title="Remover imagem"
        size="sm"
        onClose={() => setRemovingIndex(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRemovingIndex(null)}>Cancelar</Button>
            <Button variant="danger" onClick={() => remove(removingIndex)}>Remover</Button>
          </>
        }
      >
        <p>Remover esta imagem da galeria do produto?</p>
      </Modal>
    </section>
  );
}

/** @returns {Record<string, any>} */
function defaultInventoryForm(materialMode) {
  const form = defaultJewelry();
  if (materialMode) Object.assign(form, { can_sell: false, can_use_in_service: true, can_publish: false, photo_url: "", weight_grams: 0 });
  return { ...form, item_classification: materialMode ? "material" : "resale" };
}

/** @param {{ materialMode?: boolean, suppliers?: any[], options?: any, categoryOptions?: any[], categories?: any[], pricingSettings?: Record<string, any>, editing?: any, onSaved?: (...args: any[]) => any, onMovementOpen?: (...args: any[]) => any }} props */
export function JewelryEditor({ materialMode = false, suppliers = [], options, categoryOptions = JEWELRY_CATEGORY_OPTIONS, categories = [], pricingSettings = {}, editing, onSaved, onMovementOpen }) {
  const [form, setForm] = useState(() => defaultInventoryForm(materialMode));
  const [error, setError] = useState("");
  const [editorTab, setEditorTab] = useState("dados");
  const [editingVariantIndex, setEditingVariantIndex] = useState(null);
  const [confirmPricing, setConfirmPricing] = useState(false);
  const editorCategoryOptions = categoryOptions.filter((name) => {
    const category = asArray(categories).find((item) => item.name === name);
    if (name === editing?.category) return true;
    return Number(category?.is_active ?? 1) && category?.usage_scope !== (materialMode ? "product" : "material");
  });

  useEffect(() => {
    setForm(editing ? normalizeJewelryForm(editing) : defaultInventoryForm(materialMode));
    setError("");
    setEditorTab("dados");
    setEditingVariantIndex(null);
  }, [editing?.id, materialMode]);

  useEffect(() => {
    if (!form.name) return;
    setForm((current) => ({
      ...current,
      variants: current.variants.map((variant, index) =>
        variant.sku ? variant : { ...variant, sku: `${jewelrySkuBase(current)}-${String(index + 1).padStart(2, "0")}` },
      )
    }));
  }, [form.name, form.category]);

  async function submit(event) {
    event.preventDefault();
    setError("");
    if (form.track_stock && form.variants.some((variant) => Number(variant.quantity) < 0)) {
      setError("A quantidade em estoque não pode ser negativa.");
      return;
    }
    const pricedVariants = form.variants.map((variant) => ({
      ...variant,
      ...calculateVariantPricing(variant, pricingSettings)
    }));
    const saleValues = pricedVariants.map((variant) => Number(variant.sale_value || 0)).filter((value) => value > 0);
    const payload = {
      ...form,
      category_id: form.category_id || asArray(categories).find((category) => category.name === form.category)?.id,
      variants: pricedVariants,
      images: form.images,
      gallery_urls: form.images?.length ? form.images.map((image) => image.image_url) : parseGalleryUrls(form.gallery_urls),
      material: pricedVariants[0]?.material || "",
      color: pricedVariants[0]?.color || "",
      size: pricedVariants[0]?.size || "",
      thickness: pricedVariants[0]?.thickness || "",
      stem_length: pricedVariants[0]?.length || "",
      thread_type: pricedVariants[0]?.thread_type || "",
      supplier: pricedVariants[0]?.supplier || "",
      sku: form.sku || "",
      quantity: pricedVariants.reduce((sum, variant) => sum + Number(variant.quantity || 0), 0),
      cost_value: Math.min(...pricedVariants.map((variant) => Number(variant.cost_value || 0))),
      sale_value: saleValues.length ? Math.min(...saleValues) : 0,
      virtual_store_active: Boolean(form.virtual_store_active),
      is_catalog_active: Boolean(form.is_catalog_active),
      is_published: Boolean(form.is_published),
      is_featured: Boolean(form.is_featured),
      is_new: Boolean(form.is_new),
      is_most_wanted: Boolean(form.is_most_wanted),
      is_promotion: Boolean(form.is_promotion),
      is_last_units: Boolean(form.is_last_units),
      image_url: form.images?.find((image) => image.is_primary)?.image_url || form.images?.[0]?.image_url || form.image_url
    };
    const response = await apiFetch(`/jewelry${editing ? `/${editing.id}` : ""}`, {
      method: editing ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    });
    const json = await response.json().catch(() => ({}));
    if (!response.ok) return setError(json.message || json.error || "Não foi possível salvar a joia.");
    setForm(defaultInventoryForm(materialMode));
    onSaved(json);
  }

  const potentialProfit = form.variants.reduce(
    (sum, variant) => sum + Math.max(0, Number(variant.sale_value || 0) - Number(variant.cost_value || 0)) * Number(variant.quantity || 0),
    0
  );

  function updateVariant(index, patch) {
    const pricingFields = ["cost_value", "purchase_cost", "allocated_freight", "additional_cost", "price_multiplier", "price_rounding_mode", "price_manually_overridden", "sale_value"];
    setForm((current) => ({
      ...current,
      variants: current.variants.map((variant, variantIndex) => {
        if (variantIndex !== index) return variant;
        const nextVariant = { ...variant, ...patch };
        return pricingFields.some((field) => Object.prototype.hasOwnProperty.call(patch, field))
          ? { ...nextVariant, ...calculateVariantPricing(nextVariant, pricingSettings), ...Object.fromEntries(["purchase_cost", "cost_value", "allocated_freight", "additional_cost", "sale_value"].filter((field) => typeof patch[field] === "string").map((field) => [field, patch[field]])) }
          : nextVariant;
      })
    }));
  }

  function applyPricingToAll() {
    setConfirmPricing(false);
    if (!form.variants.length) return;
    const source = form.variants[0];
    setForm((current) => ({
      ...current,
      variants: current.variants.map((variant) => {
        const nextVariant = {
          ...variant,
          purchase_cost: source.purchase_cost,
          allocated_freight: source.allocated_freight,
          additional_cost: source.additional_cost,
          price_multiplier: source.price_multiplier,
          price_rounding_mode: source.price_rounding_mode,
          price_manually_overridden: false
        };
        return { ...nextVariant, ...calculateVariantPricing(nextVariant, pricingSettings) };
      })
    }));
  }

  function addVariant() {
    setForm((current) => {
      const nextIndex = current.variants.length + 1;
      return {
        ...current,
        variants: [
          ...current.variants,
          {
            ...defaultJewelryVariant(nextIndex),
            sku: `${jewelrySkuBase(current)}-${String(nextIndex).padStart(2, "0")}`
          }
        ]
      };
    });
    setEditorTab("variacoes");
    setEditingVariantIndex(form.variants.length);
  }

  function removeVariant(index) {
    if (form.variants.length === 1) return setError("O produto precisa ter ao menos uma variação.");
    setForm((current) => ({ ...current, variants: current.variants.filter((_, variantIndex) => variantIndex !== index) }));
  }

  return (
    <form id="jewelry-editor-form" className="panel jewelry-editor stock-editor" onSubmit={submit}>
      <div className="panel-heading">
        <div>
          <span className="eyebrow">Estoque unificado</span>
          <h2>{materialMode ? editing ? "Editar material" : "Novo material" : editing ? "Editar Produto" : "Novo Produto"}</h2>
          <span>{materialMode ? "Cadastre o material e selecione sua variação ao registrar a compra." : "Cadastre a joia uma vez e controle cada medida separadamente."}</span>
        </div>
      </div>

      <Tabs value={editorTab} onValueChange={setEditorTab}>
      <Tabs.List className="editor-tabs" aria-label="Seções do produto">
        {[
          ["dados", "Dados"],
          ["variacoes", `Variações (${form.variants.length})`],
          ["movimentacao", "Movimentação"],
          ...(editing && can(readStoredSession()?.user || {}, "inventory.edit") ? [["composicao", "Composição"]] : []),
          ["comercial", "Comercial"],
          ["virtual", "Catálogo"]
        ].map(([id, label]) => (
            <Tabs.Trigger key={id} value={id}>{label}</Tabs.Trigger>))}
      </Tabs.List>
      </Tabs>

      {editorTab === "dados" && (
        <div className="editor-section">
          <div className="form-grid">
            <Input label={materialMode ? "Nome do material" : "Nome do Produto"} value={form.name} onChange={(value) => setForm({ ...form, name: value })} required />
            <Select
              label="Finalidade principal"
              value={form.item_classification || (form.can_sell ? "resale" : "material")}
              onChange={(item_classification) => setForm({ ...form, item_classification })}
            >
              <option value="resale">Produto para revenda</option>
              <option value="material">Material de consumo</option>
            </Select>
            <Select
              label="Categoria"
              value={form.category}
              onChange={(value) => {
                const selectedCategory = asArray(categories).find((category) => category.name === value);
                setForm({ ...form, category: value, category_id: selectedCategory?.id || "" });
              }}
              required
            >
              <option value="">Selecione</option>
              {[...new Set([...editorCategoryOptions, ...(editing?.category ? [editing.category] : [])])].map((item) => (
                  <option key={item} value={item}>{item}</option>),
              )}
            </Select>
            {form.category === "Argolas" && (
              <Select label="Subcategoria" value={form.subcategory} onChange={(value) => setForm({ ...form, subcategory: value })}>
                <option value="">Selecione</option>
                {["Segmento", "Clicker", "D-Ring", "Captive", "Hinged Ring"].map((item) => (
                  <option key={item}>{item}</option>))}
              </Select>
            )}
            <ProductGalleryManager
              images={form.images}
              productName={form.name}
              onChange={(images) => setForm({
                ...form,
                images,
                photo_url: images.find((image) => image.is_primary)?.image_url || images[0]?.image_url || form.photo_url,
                image_url: images.find((image) => image.is_primary)?.image_url || images[0]?.image_url || form.image_url
              })}
            />
          </div>
          <div className="form-grid">
            <Input label="Pedra" value={form.stone} onChange={(value) => setForm({ ...form, stone: value })} />
            <Input label="Indicação de Uso" value={form.piercing_type} onChange={(value) => setForm({ ...form, piercing_type: value })} />
          </div>
          <Textarea label="Descrição curta" value={form.description} onChange={(value) => setForm({ ...form, description: value })} />
          <Textarea label="Observações internas" value={form.notes} onChange={(value) => setForm({ ...form, notes: value })} />
          {materialMode && form.variants.length === 1 && (
            <div className="form-grid">
            <Input type="number" min="0" step="1" label="Quantidade em estoque" value={form.variants[0].quantity} onChange={(quantity) => updateVariant(0, { quantity })} />
            <Input type="number" min="0" step="0.01" label="Custo unitário" value={form.variants[0].purchase_cost} onChange={(purchase_cost) => updateVariant(0, { purchase_cost })} />
            <Input type="number" min="0" step="1" label="Estoque mínimo" value={form.low_stock_threshold} onChange={(low_stock_threshold) => { setForm((current) => ({ ...current, low_stock_threshold, variants: current.variants.map((variant) => ({ ...variant, low_stock_threshold })) })); }} />
            <Select label="Fornecedor (opcional)" value={String(form.supplier_id || "")} onChange={(supplier_id) => { const supplier = suppliers.find((item) => String(item.id) === supplier_id)?.name || ""; setForm((current) => ({ ...current, supplier_id, supplier, variants: current.variants.map((variant) => ({ ...variant, supplier })) })); }}>
              <option value="">Sem fornecedor vinculado</option>
              {suppliers.map((supplier) => (
                  <option key={supplier.id} value={supplier.id}>{supplier.name}</option>))}
            </Select>
          </div>
          )}
          <div className="form-grid">
            <Input label="Unidade de estoque" value={form.stock_unit} onChange={(value) => setForm({ ...form, stock_unit: value })} />
            <Input label="Unidade de compra" value={form.purchase_unit} onChange={(value) => setForm({ ...form, purchase_unit: value })} />
            <Input label="Unidade de consumo" value={form.consumption_unit} onChange={(value) => setForm({ ...form, consumption_unit: value })} />
            <Input type="number" label="Conversão compra → estoque" value={form.purchase_to_stock_factor} onChange={(value) => setForm({ ...form, purchase_to_stock_factor: value })} />
          </div>
          <div className="chip-toggle-grid">
            <Switch className="toggle-chip" label="Pode ser vendido" checked={Boolean(form.can_sell)} onChange={(value) => setForm({ ...form, can_sell: value })} />
            <Switch className="toggle-chip" label="Pode ser usado em procedimento" checked={Boolean(form.can_use_in_service)} onChange={(value) => setForm({ ...form, can_use_in_service: value })} />
            <Switch className="toggle-chip" label="Controla estoque" checked={Boolean(form.track_stock)} onChange={(value) => setForm({ ...form, track_stock: value })} />
            <Switch className="toggle-chip" label="Controla lote e validade" checked={Boolean(form.track_lots)} onChange={(value) => setForm({ ...form, track_lots: value })} />
            <Switch className="toggle-chip" label="Pode aparecer no catálogo" checked={Boolean(form.can_publish)} onChange={(value) => setForm({ ...form, can_publish: value, is_catalog_active: value ? form.is_catalog_active : false, is_published: value ? form.is_published : false, virtual_store_active: value ? form.virtual_store_active : false })} />
          </div>
        </div>
      )}

      {editorTab === "variacoes" && (
        <div className="editor-section">
          <div className="variant-editor-heading">
            <div>
              <h3>Variações do Produto</h3>
              <p>Cada combinação possui SKU, preço e estoque próprios.</p>
            </div>
            <div className="product-movement-actions">
              <Button variant="secondary" onClick={() => setConfirmPricing(true)}>Aplicar custo e multiplicador a todas</Button>
              <Button variant="primary" onClick={addVariant}>+ Nova Variação</Button>
            </div>
          </div>
          <div className="variant-editor-list">
            {form.variants.map((variant, index) => {
              const measure = variant.diameter
                ? `Diâmetro ${variant.diameter}`
                : variant.length
                  ? `Comprimento ${variant.length}`
                  : variant.size
                    ? `Tamanho ${variant.size}`
                    : variant.variation_name || `Variação ${index + 1}`;
              const specifications = [
                variant.thickness && `${variant.thickness}`,
                variant.material && elegantProductName(variant.material),
                variant.thread_type && `Rosca ${elegantProductName(variant.thread_type)}`
              ].filter(Boolean);
              return (
                <article className="variant-editor-card compact" key={variant.id || index}>
                  <div className="variant-card-measure">
                    <strong>{measure}</strong>
                    {variant.variation_name && !measure.toLocaleLowerCase("pt-BR").includes(String(variant.variation_name).toLocaleLowerCase("pt-BR")) && (
                        <small>{variant.variation_name}</small>
                      )}
                  </div>
                  <div className="variant-card-specs">
                    {specifications.length
                      ? (
                      specifications.map((specification) => <span key={specification}>{specification}</span>)
                    )
                      : (
                      <span>Configure as especificações</span>
                    )}
                  </div>
                  <div className="variant-card-business">
                    <span><small>Estoque</small><strong>{Number(variant.quantity || 0)} un</strong></span>
                    <span><small>Preço</small><strong>{currency.format(variant.sale_value || 0)}</strong></span>
                    <span><small>SKU</small><strong>{variant.sku || "Não informado"}</strong></span>
                  </div>
                  <div className="variant-card-actions">
                    <button type="button" aria-label="Editar Variação" title="Editar Variação" onClick={() => setEditingVariantIndex(index)}><Pencil size={16} /></button>
                    <button type="button" aria-label="Excluir Variação" title="Excluir Variação" onClick={() => removeVariant(index)}><Trash2 size={16} /></button>
                  </div>
                </article>
              );
            })}
          </div>
          <Modal
            open={confirmPricing}
            title="Aplicar precificação a todas as variações"
            size="sm"
            onClose={() => setConfirmPricing(false)}
            footer={
              <>
                <Button variant="secondary" onClick={() => setConfirmPricing(false)}>Cancelar</Button>
                <Button variant="primary" onClick={applyPricingToAll}>Aplicar</Button>
              </>
            }
          >
            <p>Aplicar custo, frete, multiplicador e arredondamento da primeira variação para todas as variações?</p>
            <p>Preços finais definidos manualmente serão recalculados.</p>
          </Modal>
          {editingVariantIndex !== null && form.variants[editingVariantIndex] && (
            <VariantEditModal
              category={form.category}
              variant={form.variants[editingVariantIndex]}
              pricingSettings={pricingSettings}
              onChange={(patch) => updateVariant(editingVariantIndex, patch)}
              onClose={() => setEditingVariantIndex(null)}
            />
          )}
        </div>
      )}

      {editorTab === "composicao" && editing && (
        <JewelryCompositionEditor item={editing} />
      )}

      {editorTab === "movimentacao" && (
        <div className="editor-section">
          <div className="variant-editor-heading">
            <div>
              <h3>Movimentação de Estoque</h3>
              <p>Registre entradas e saídas sem misturar o histórico com o cadastro das variações.</p>
            </div>
            {editing?.id && (
              <div className="product-movement-actions">
                <Button variant="secondary" onClick={() => onMovementOpen?.(editing, "Entrada")}>Registrar Entrada</Button>
                <Button variant="secondary" onClick={() => onMovementOpen?.(editing, "Saída")}>Registrar Saída</Button>
              </div>
            )}
          </div>
          {editing?.id
            ? (
            <StockMovementHistory jewelryId={editing.id} />
          ) : (
            <p className="empty-state">Salve o produto antes de registrar movimentações.</p>
          )}
        </div>
      )}

      {editorTab === "comercial" && (
        <div className="editor-section">
          <div className="form-grid">
            <Input label="Localização Física" value={form.physical_location} onChange={(value) => setForm({ ...form, physical_location: value })} />
          </div>
          <div className="inventory-stat-box">
            <div><span>Variações Ativas</span><strong>{form.variants.length}</strong></div>
            <div><span>Total de Peças</span><strong>{form.variants.reduce((sum, variant) => sum + Number(variant.quantity || 0), 0)}</strong></div>
            <div><span>Lucro Potencial</span><strong>{currency.format(potentialProfit)}</strong></div>
          </div>
          <div className="chip-toggle-grid">
            <Switch
              className="toggle-chip"
              label="Visível no catálogo público"
              checked={Boolean(form.is_catalog_active && form.is_published && form.virtual_store_active)}
              onChange={(value) => setForm({ ...form, is_catalog_active: value, is_published: value, virtual_store_active: value })}
            />
            <Switch className="toggle-chip" label="Destaque" checked={form.is_featured} onChange={(value) => setForm({ ...form, is_featured: value })} />
            <Switch className="toggle-chip" label="Promoção" checked={form.is_promotion} onChange={(value) => setForm({ ...form, is_promotion: value })} />
            <Switch className="toggle-chip" label="Lançamento" checked={form.is_new} onChange={(value) => setForm({ ...form, is_new: value })} />
            <Switch className="toggle-chip" label="Mais desejado" checked={form.is_most_wanted} onChange={(value) => setForm({ ...form, is_most_wanted: value })} />
            <Switch className="toggle-chip" label="Últimas unidades" checked={form.is_last_units} onChange={(value) => setForm({ ...form, is_last_units: value })} />
          </div>
          <p className="field-hint">Lançamento prioriza a joia na ordenação “Lançamentos”. Para aparecer na vitrine, ative também “Pode aparecer no catálogo” e “Visível no catálogo público”. Os filtros escolhidos pelo visitante continuam valendo.</p>
        </div>
      )}

      {editorTab === "virtual" && (
        <div className="editor-section">
          <p className="field-hint">A visibilidade é definida na aba Comercial. Os dados desta aba são preparados antes da publicação.</p>
          <div className="form-grid">
            <HintedInput label="URL da imagem (para catálogo)" value={form.image_url} onChange={(value) => setForm({ ...form, image_url: value })} placeholder="https://..." />
            <Input type="number" label="Peso para envio (g)" value={form.weight_grams} onChange={(value) => setForm({ ...form, weight_grams: value })} />
            <Input type="number" label="Comprimento da embalagem (cm)" value={form.package_length_cm} onChange={(value) => setForm({ ...form, package_length_cm: value })} />
            <Input type="number" label="Largura da embalagem (cm)" value={form.package_width_cm} onChange={(value) => setForm({ ...form, package_width_cm: value })} />
            <Input type="number" label="Altura da embalagem (cm)" value={form.package_height_cm} onChange={(value) => setForm({ ...form, package_height_cm: value })} />
            <Input label="Tipo de embalagem" value={form.package_type} onChange={(value) => setForm({ ...form, package_type: value })} />
            <Input type="number" label="Prazo de preparação (dias)" value={form.preparation_days} onChange={(value) => setForm({ ...form, preparation_days: value })} />
          </div>
          <Textarea label="Informações de frete / envio" value={form.shipping_info} onChange={(value) => setForm({ ...form, shipping_info: value })} placeholder="Ex.: Envio para todo o Brasil, cálculo por Correios ou transportadora, embalagem protegida." />
          <Textarea label="Observações de frete e envio" value={form.freight_notes} onChange={(value) => setForm({ ...form, freight_notes: value })} placeholder="Ex.: proteger pedra ou opala, usar caixa pequena, separar por variações." />
          <div className="form-grid">
            <Input label="SEO título" value={form.seo_title} onChange={(value) => setForm({ ...form, seo_title: value })} />
            <Input label="SEO descrição" value={form.seo_description} onChange={(value) => setForm({ ...form, seo_description: value })} />
          </div>
        </div>
      )}

      {error && <span className="form-error">{error}</span>}
    </form>
  );
}

/** @param {{ category?: any, variant?: any, pricingSettings?: Record<string, any>, onChange?: (...args: any[]) => any, onClose?: () => any }} props */
export function VariantEditModal({ category, variant, pricingSettings = {}, onChange, onClose }) {
  const normalizedCategory = removeAccents(String(category || "").toLowerCase());
  const usesDiameter = normalizedCategory.includes("argola");
  const usesLength = ["labret", "barbell reto", "barbell curvo", "nostril", "surface"].some((name) => normalizedCategory.includes(name));
  const usesSize = normalizedCategory.includes("topos") || normalizedCategory.includes("microdermal") || normalizedCategory.includes("ouro");
  const usesThickness = !normalizedCategory.includes("topos") && !normalizedCategory.includes("microdermal");
  const usesThread = ["labret", "barbell", "nostril", "topos", "ouro"].some((name) => normalizedCategory.includes(name));
  const selectedColors = splitColorOptions(variant.color);
  const pricing = calculateVariantPricing(variant, pricingSettings);
  const priceAdjusted = Math.abs(Number(variant.sale_value || 0) - centsToMoney(pricing.suggested_price_cents)) > 0.009;
  const margin = pricing.sale_price_cents ? Math.max(0, Math.round(((pricing.sale_price_cents - pricing.total_cost_cents) / pricing.sale_price_cents) * 100)) : 0;

  function updatePricing(patch) {
    const nextVariant = { ...variant, ...patch };
    const calculated = calculateVariantPricing(nextVariant, pricingSettings);
    // Derived cents update immediately, without rewriting editable input text.
    const drafts = Object.fromEntries(["purchase_cost", "cost_value", "allocated_freight", "additional_cost", "sale_value"]
      .filter((field) => typeof nextVariant[field] === "string" && (field !== "sale_value" || nextVariant.price_manually_overridden) && !(patch.estimate_cost_from_sale && ["purchase_cost", "cost_value"].includes(field)))
      .map((field) => [field, nextVariant[field]]));
    onChange({ ...calculated, ...patch, ...drafts });
  }

  function estimateCostFromSale() {
    updatePricing({ estimate_cost_from_sale: true, price_manually_overridden: true });
  }

  function toggleColor(color) {
    const nextColors = selectedColors.includes(color)
      ? selectedColors.filter((item) => item !== color)
      : [...selectedColors, color];
    onChange({ color: nextColors.join(", ") });
  }

  return (
    <Modal
      open
      title="Editar variação"
      subtitle={`Configure apenas as especificações necessárias para ${category || "esta categoria"}.`}
      size="lg"
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button variant="primary" onClick={onClose}>Salvar variação</Button></>}
    >
      <div className="variant-modal-fields">
          <Input label="Nome da Variação" value={variant.variation_name} onChange={(value) => onChange({ variation_name: value })} />
          <Input type="number" step="0.1" min="0" label="Tamanho do Topo (mm)" value={variant.top_size_mm ?? ""} onChange={(value) => onChange({ top_size_mm: value })} />
          {usesSize && (
          <Input label="Tamanho / Medida" value={variant.size} onChange={(value) => onChange({ size: value })} />
        )}
          {usesDiameter && (
          <Input label="Diâmetro" value={variant.diameter} onChange={(value) => onChange({ diameter: value })} />
        )}
          {usesLength && (
            <Select label="Comprimento" value={variant.length} onChange={(value) => onChange({ length: value })}>
              <option value="">Selecione</option>
              {JEWELRY_LENGTH_OPTIONS.map((option) => (
              <option key={option}>{option}</option>
            ))}
            </Select>
          )}
          {usesThickness && (
            <Select label="Espessura" value={variant.thickness} onChange={(value) => onChange({ thickness: value })}>
              <option value="">Selecione</option>
              {JEWELRY_THICKNESS_OPTIONS.map((option) => (
              <option key={option}>{option}</option>))}
            </Select>
          )}
          <Select label="Material" value={variant.material} onChange={(value) => onChange({ material: value })}>
            <option>Titânio ASTM F136</option><option>Ouro 14k</option><option>Ouro 18k</option><option>Aço</option><option>Outro</option>
          </Select>
          <fieldset className="anodization-fieldset">
            <legend>Observações de Cor / Anodização</legend>
            <p>Selecione todas as cores que o cliente poderá solicitar para esta mesma joia.</p>
            <div className="anodization-color-grid">
              {ANODIZATION_COLOR_OPTIONS.map((option) => (
                <button
                  key={option.name}
                  type="button"
                  className={selectedColors.includes(option.name) ? "active" : ""}
                  onClick={() => toggleColor(option.name)}
                >
                  <span style={{ backgroundColor: option.color }} />
                  {option.name}
                  {selectedColors.includes(option.name) && <CheckCircle2 size={15} />}
                </button>
              ))}
            </div>
          </fieldset>
          <Select label="Lado" value={variant.side} onChange={(value) => onChange({ side: value })}>
            <option value="">Não se aplica</option><option>Direito</option><option>Esquerdo</option><option>Universal</option>
          </Select>
          <Input label="Cor da pedraria" value={variant.stone_color} onChange={(value) => onChange({ stone_color: value })} />
          {usesThread && (
            <Select label="Tipo de Rosca" value={variant.thread_type} onChange={(value) => onChange({ thread_type: value })}>
              <option value="">Sem Rosca</option>
              {JEWELRY_THREAD_OPTIONS.map((option) => (
              <option key={option}>{option}</option>))}
            </Select>
          )}
          <Input label="SKU" value={variant.sku} onChange={(value) => onChange({ sku: value, sku_manually_edited: true })} required />
          <Input label="Fornecedor" value={variant.supplier} onChange={(value) => onChange({ supplier: value })} />
          <ProductGalleryManager
            images={variant.images || []}
            productName={variant.variation_name || variant.sku || "Variação"}
            onChange={(images) => onChange({ images })}
          />
          {!(variant.images || []).length && (
          <small className="pricing-note">Sem imagens próprias: esta variação herdará a galeria do produto principal no catálogo.</small>
        )}
          <section className="pricing-builder price-formation">
            <div className="price-formation-head">
              <div>
                <span className="eyebrow">Formação de preço</span>
                <h3>Custos, estratégia e preço final</h3>
                <p>Calcule do custo para o preço ou estime o custo a partir do preço final informado.</p>
              </div>
              <span className={`price-state ${variant.cost_estimated || pricing.cost_estimated ? "estimated" : priceAdjusted ? "manual" : "auto"}`}>
                {variant.cost_estimated || pricing.cost_estimated ? "Custo estimado" : priceAdjusted ? "Preço ajustado manualmente" : "Preço automático"}
              </span>
            </div>
            <div className="price-formation-grid">
              <div className="price-box">
                <strong>Custos</strong>
                <div className="form-grid">
                  <Input type="number" min="0" step="0.01" inputMode="decimal" label="Custo da Joia" value={variant.purchase_cost ?? variant.cost_value} onChange={(value) => updatePricing({ purchase_cost: value, cost_value: value, price_manually_overridden: false, cost_estimated: false })} />
                  <Input type="number" min="0" step="0.01" inputMode="decimal" label="Frete Rateado" value={variant.allocated_freight} onChange={(value) => updatePricing({ allocated_freight: value, price_manually_overridden: false })} />
                  <Input type="number" min="0" step="0.01" inputMode="decimal" label="Outros Custos" value={variant.additional_cost} onChange={(value) => updatePricing({ additional_cost: value, price_manually_overridden: false })} />
                  <div className="money-readout"><small>Custo total</small><b>{currency.format(centsToMoney(pricing.total_cost_cents))}</b></div>
                </div>
              </div>
              <div className="price-box">
                <strong>Estratégia de preço</strong>
                <div className="form-grid">
                  <Select label="Multiplicador" value={variant.price_multiplier || pricingSettings.default_price_multiplier || 3} onChange={(value) => updatePricing({ price_multiplier: Number(value), price_manually_overridden: false })}>
                    {PRICE_MULTIPLIER_OPTIONS.map((option) => (
                    <option key={option} value={option}>{option}x</option>))}
                  </Select>
                  <Select label="Arredondamento" value={variant.price_rounding_mode || pricingSettings.price_rounding_mode || "exact"} onChange={(value) => updatePricing({ price_rounding_mode: value, price_manually_overridden: false })}>
                    {PRICE_ROUNDING_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                  </Select>
                  <Input type="number" min="0" step="0.01" inputMode="decimal" label="Preço Final de Venda" value={variant.sale_value} onChange={(value) => updatePricing({ sale_value: value, price_manually_overridden: true })} required />
                  <div className="pricing-actions-inline">
                    <Button variant="secondary" onClick={() => updatePricing({ sale_value: centsToMoney(pricing.suggested_price_cents), price_manually_overridden: false, cost_estimated: false })}>Usar preço sugerido</Button>
                    <Button variant="secondary" onClick={estimateCostFromSale}>Calcular custo pelo preço final</Button>
                  </div>
                </div>
              </div>
            </div>
            <div className="pricing-preview price-summary-cards">
              <span><small>Custo Total</small><strong>{currency.format(centsToMoney(pricing.total_cost_cents))}</strong></span>
              <span><small>Multiplicador</small><strong>{pricing.price_multiplier}x</strong></span>
              <span><small>Preço Sugerido</small><strong>{currency.format(centsToMoney(pricing.suggested_price_cents))}</strong></span>
              <span><small>Preço Final</small><strong>{currency.format(centsToMoney(pricing.sale_price_cents))}</strong></span>
              <span><small>Margem estimada</small><strong>{margin}%</strong></span>
            </div>
            {(variant.cost_estimated || pricing.cost_estimated) && (
            <small className="pricing-note">Custo estimado a partir do preço final. Revise o custo real quando tiver a nota ou custo de compra.</small>
          )}
          </section>
          <div className="form-grid">
            <Input type="number" min="0" label="Estoque Atual" value={variant.quantity} onChange={(value) => onChange({ quantity: value })} required />
            <Input type="number" min="0" label="Estoque Mínimo" value={variant.low_stock_threshold} onChange={(value) => onChange({ low_stock_threshold: value })} />
          </div>
          <p className="field-hint">O mínimo está incluído no alerta crítico. Com mínimo 5: de 1 a 5 unidades é crítico; de 6 a 10 é baixo estoque; acima de 10 é disponível. Zero unidades é esgotado.</p>
          <Switch label="Variação Ativa" checked={variant.is_active} onChange={(value) => onChange({ is_active: value })} />
      </div>
    </Modal>
  );
}

export function StockMovementHistory({ jewelryId }) {
  const { data } = useFetch(`/jewelry/${jewelryId}/movements`);
  const movements = data || [];
  return (
    <div className="movement-history">
      <h3>Histórico de movimentação</h3>
      <div className="movement-history-list">
        {movements.slice(0, 6).map((movement) => (
          <div key={movement.id}>
            <strong>{movement.movement_type}</strong>
            <span>{movement.quantity} un · {formatDate(movement.movement_date)}</span>
            {movement.notes && <small>{movement.notes}</small>}
          </div>
        ))}
        {!movements.length && <p className="empty-state">Nenhuma movimentação registrada.</p>}
      </div>
    </div>
  );
}

export function StockMovementModal({ item, initialType = "Entrada", onClose, onSave }) {
  const [form, setForm] = useState(/** @type {Record<string, any>} */ ({
    quantity: 1,
    movement_type: initialType,
    variant_id: item?.variants?.[0]?.id || "",
    notes: ""
  }));

  useEffect(() => {
    setForm({
      quantity: 1,
      movement_type: initialType,
      variant_id: item?.variants?.[0]?.id || "",
      notes: ""
    });
  }, [item?.id, initialType]);

  if (!item) return null;

  async function submit(event) {
    event.preventDefault();
    await onSave({
      quantity: Math.max(1, Number(form.quantity || 0)),
      movement_type: form.movement_type,
      variant_id: form.variant_id,
      notes: form.notes,
      movement_date: new Date().toISOString().slice(0, 10)
    });
  }

  return (
    <Modal
      open
      title={elegantProductName(item.name)}
      subtitle={initialType === "Saída" ? "Saída rápida" : "Entrada rápida"}
      onClose={onClose}
      footer={<><Button variant="secondary" onClick={onClose}>Cancelar</Button><Button variant="primary" type="submit" form="stock-movement-form">Salvar movimentação</Button></>}
    >
      <form id="stock-movement-form" className="stock-movement-form" onSubmit={submit}>
        <div className="form-grid">
          <SmartCombobox label="Variação" value={form.variant_id} options={item.variants || []} onChange={(value) => setForm({ ...form, variant_id: value })} required getLabel={(variant) => variant.variation_name || variant.sku} getMeta={(variant) => [variant.sku, variant.material, variant.color, variant.size, `${variant.quantity} un`].filter(Boolean).join(" · ")} isDisabled={(variant) => initialType === "Saída" && Number(variant.quantity || 0) <= 0} />
          <Input type="number" label="Quantidade" value={form.quantity} onChange={(value) => setForm({ ...form, quantity: value })} required />
          <Select label="Tipo" value={form.movement_type} onChange={(value) => setForm({ ...form, movement_type: value })} required>
            <option>Entrada</option>
            <option>Saída</option>
            <option>Venda</option>
            <option>Ajuste</option>
            <option>Perda</option>
          </Select>
        </div>
        <Textarea label="Observação" value={form.notes} onChange={(value) => setForm({ ...form, notes: value })} />
        <p className="movement-date-hint">Data automática: {new Date().toLocaleDateString("pt-BR")}</p>
      </form>
    </Modal>
  );
}

export function CategoryManager({ categories = [], onChanged, headerActions }) {
  const [form, setForm] = useState({ name: "", description: "", is_active: true, usage_scope: "both" });
  const [editing, setEditing] = useState(null);
  const [modalOpen, setModalOpen] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState(null);
  const [deleteMode, setDeleteMode] = useState("move");
  const [targetCategory, setTargetCategory] = useState("");
  const [error, setError] = useState("");
  const rows = asArray(categories).map(normalizeManagedCategory).filter((item) => item.name);
  const activeTargets = rows.filter((item) => Number(item.is_active ?? 1));

  function openNew() {
    setEditing(null);
    setForm({ name: "", description: "", is_active: true, usage_scope: "both" });
    setError("");
    setModalOpen(true);
  }

  function openEdit(category) {
    setEditing(category);
    setForm({ name: category.name || "", description: category.description || "", is_active: Boolean(Number(category.is_active ?? 1)), usage_scope: category.usage_scope || "both" });
    setError("");
    setModalOpen(true);
  }

  async function save(event) {
    event.preventDefault();
    setError("");
    const response = await apiFetch(`/inventory-categories${editing?.id ? `/${editing.id}` : ""}`, {
      method: editing?.id ? "PATCH" : "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(form)
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return setError(payload.error || "Não foi possível salvar a categoria.");
    setModalOpen(false);
    setEditing(null);
    onChanged?.();
  }

  function openDelete(category) {
    if (!category.id) {
      openEdit(category);
      return;
    }
    setDeleteTarget(category);
    setDeleteMode(Number(category.product_count || 0) > 0 ? "move" : "delete");
    setTargetCategory(activeTargets.find((item) => item.name !== category.name)?.name || "");
    setError("");
  }

  async function confirmCategoryAction() {
    if (!deleteTarget) return;
    setError("");
    let response;
    if (deleteMode === "move") {
      response = await apiFetch(`/inventory-categories/${deleteTarget.id}/move-products`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ target_category: targetCategory })
      });
      if (response.ok) response = await apiFetch(`/inventory-categories/${deleteTarget.id}`, { method: "DELETE" });
    } else if (deleteMode === "deactivate") {
      response = await apiFetch(`/inventory-categories/${deleteTarget.id}?action=deactivate`, { method: "DELETE" });
    } else {
      response = await apiFetch(`/inventory-categories/${deleteTarget.id}`, { method: "DELETE" });
    }
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return setError(payload.error || "Não foi possível concluir a ação.");
    setDeleteTarget(null);
    onChanged?.();
  }

  async function toggleCategoryStatus(category) {
    if (!category.id) return openEdit(category);
    setError("");
    const response = await apiFetch(`/inventory-categories/${category.id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: category.name,
        description: category.description || "",
        is_active: !Number(category.is_active ?? 1)
      })
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) return setError(payload.error || "Não foi possível atualizar a categoria.");
    onChanged?.();
  }

  return (
    <section className="panel category-manager-panel">
      <CrudHeader
        title="Categorias"
        subtitle="Organize os tipos de joia usados no cadastro e nos filtros de produtos."
        actions={headerActions}
        actionLabel="Nova categoria"
        onAction={openNew}
      />
      {error && !modalOpen && !deleteTarget && <span className="form-error">{error}</span>}
      <CategoryManagementTable
        rows={rows}
        onEdit={openEdit}
        onToggleStatus={toggleCategoryStatus}
        onDelete={openDelete}
      />
      <Modal
        open={modalOpen}
        title={editing ? "Editar categoria" : "Nova categoria"}
        onClose={() => setModalOpen(false)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setModalOpen(false)}>Cancelar</Button>
            <Button type="submit" form="category-form">Salvar</Button>
          </>
        }
      >
        <form id="category-form" onSubmit={save} className="stack">
          <Input label="Nome" value={form.name} onChange={(value) => setForm({ ...form, name: value })} required />
          <Textarea label="Descrição" value={form.description} onChange={(value) => setForm({ ...form, description: value })} />
          <Select label="Uso da categoria" value={form.usage_scope} onChange={(usage_scope) => setForm({ ...form, usage_scope })}>
            <option value="both">Produtos e materiais</option><option value="product">Produtos e joias</option><option value="material">Materiais de procedimento</option>
          </Select>
          <Switch label="Categoria Ativa" checked={form.is_active} onChange={(value) => setForm({ ...form, is_active: value })} />
          {error && <span className="form-error">{error}</span>}
        </form>
      </Modal>
      <Modal
        open={!!deleteTarget}
        title="Excluir ou tratar categoria"
        onClose={() => setDeleteTarget(null)}
        footer={
          <>
            <Button variant="secondary" onClick={() => setDeleteTarget(null)}>Cancelar</Button>
            <Button onClick={confirmCategoryAction}>Confirmar</Button>
          </>
        }
      >
        {deleteTarget && (
          <div className="stack">
            <p><strong>{deleteTarget.name}</strong></p>
            <p>{Number(deleteTarget.product_count || 0)} produtos e {Number(deleteTarget.variant_count || 0)} variações relacionadas.</p>
            {Number(deleteTarget.product_count || 0) > 0 ? (
              <>
                <Select label="Ação" value={deleteMode} onChange={setDeleteMode}>
                  <option value="move">Mover produtos e excluir categoria</option>
                  <option value="deactivate">Manter categoria inativa</option>
                </Select>
                {deleteMode === "move" && (
                  <Select label="Categoria de destino" value={targetCategory} onChange={setTargetCategory}>
                    <option value="">Selecione</option>
                    {activeTargets.filter((item) => item.name !== deleteTarget.name).map((item) => (
                        <option key={item.name}>{item.name}</option>))}
                  </Select>
                )}
              </>
            ) : (
              <p>Esta categoria está vazia e pode ser excluída com segurança.</p>
            )}
            {error && <span className="form-error">{error}</span>}
          </div>
        )}
      </Modal>
    </section>
  );
}

function CategoryManagementTable({ rows = [], onEdit, onToggleStatus, onDelete }) {
  return (
    <div data-testid="inventory-category-management-table">
      <DataView
        rows={asArray(rows)}
        rowKey={(category) => category.row_key}
        defaultSort={{ key: "name", dir: "asc" }}
        searchPlaceholder="Buscar categoria"
        filters={[
          {
            key: "status",
            label: "Status",
            type: "select",
            options: [{ value: "ativa", label: "Ativa" }, { value: "inativa", label: "Inativa" }],
            match: (category, value) => (Number(category.is_active ?? 1) ? "ativa" : "inativa") === value
          }
        ]}
        columns={[
          {
            key: "name",
            label: "Categoria",
            value: (category) => `${category.name} ${category.description || ""}`,
            render: (category) => (
              <>
                <strong>{category.name}</strong>
                {category.description && (
                  <><br /><small>{category.description}</small></>
                )}
              </>
            )
          },
          {
            key: "product_count",
            label: "Produtos",
            value: (category) => Number(category.product_count || 0),
            render: (category) => (
              <>
                <strong>{Number(category.product_count || 0)}</strong>
                <br />
                <small>{Number(category.variant_count || 0)} variações</small>
              </>
            )
          },
          {
            key: "status_label",
            label: "Status",
            value: (category) => category.status_label,
            render: (category) => (
              <StatusBadge status={category.status_label} tone={Number(category.is_active ?? 1) ? "ok" : "neutral"} />
            )
          }
        ]}
        actions={(category) => (
          <RowActions actions={[
            { label: "Editar", onClick: () => onEdit(category) },
            { label: Number(category.is_active ?? 1) ? "Desativar" : "Ativar", onClick: () => onToggleStatus(category) },
            { label: "Excluir", onClick: () => onDelete(category), danger: true }
          ]} />
        )}
        empty="Nenhuma categoria cadastrada ainda."
      />
    </div>
  );
}
export function JewelryTable({ items, search, onSearchChange, filters, filterValues, onFilterChange, onOpen, onEdit, onMovement, onArchive, onDelete }) {
  return (
    <div className="inventory-admin-table compact-inventory-table">
      <DataView
        rows={asArray(items)}
        mode="server"
        search={search}
        onSearchChange={onSearchChange}
        searchPlaceholder="Buscar por produto, SKU ou variação"
        filters={filters}
        filterValues={filterValues}
        onFilterChange={onFilterChange}
        paginated={false}
        defaultSort={{ key: "name", dir: "asc" }}
        columns={[
          {
            key: "name",
            label: "Produto",
            value: (item) => elegantProductName(item.name),
            render: (item) => (
              <div
                className={`inventory-product-cell${onOpen ? " clickable-product-row" : ""}`}
                role={onOpen ? "button" : undefined}
                tabIndex={onOpen ? 0 : undefined}
                onClick={() => onOpen?.(item)}
                onKeyDown={(event) => {
                  if (event.key === "Enter" || event.key === " ") onOpen?.(item);
                }}
              >
                <img src={catalogImageUrl(item.photo_url)} alt={elegantProductName(item.name)} />
                <span>
                  <strong>{elegantProductName(item.name)}</strong>
                  <small>{[item.category, item.subcategory].map(cleanDisplayText).filter(Boolean).join(" · ")}</small>
                </span>
              </div>
            )
          },
          {
            key: "variant_count",
            label: "Variações",
            value: (item) => Number(item.variant_count || item.variants?.length || 0),
            render: (item) => item.variant_count || item.variants?.length || 0
          },
          { key: "quantity", label: "Estoque Total", value: (item) => Number(item.quantity || 0) },
          {
            key: "status",
            label: "Status",
            value: (item) => inventoryStatusLabel(item),
            render: (item) => (
              <StatusBadge status={inventoryStatusLabel(item)} className={`inventory-status ${inventoryStatusClass(item)}`} />
            ),
          },
          {
            key: "sale_value",
            label: "Venda",
            value: (item) => Number(item.sale_value || 0),
            render: (item) => `A partir de ${currency.format(item.sale_value || 0)}`
          }
        ]}
        actions={(item) => (
          <RowActions actions={[
            { label: "Editar", onClick: () => onEdit?.(item) },
            onMovement ? { label: "Entrada", onClick: () => onMovement(item, "Entrada") } : null,
            onMovement ? { label: "Saída", onClick: () => onMovement(item, "Saída") } : null,
            onArchive ? { label: item.status === "arquivado" ? "Ativar" : "Desativar", onClick: () => onArchive(item) } : null,
            onDelete ? { label: "Excluir permanentemente", onClick: () => onDelete(item), danger: true } : null
          ].filter(Boolean)} />
        )}
        empty="Nenhuma joia cadastrada ainda."
      />
    </div>
  );
}

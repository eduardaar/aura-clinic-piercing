import { elegantProductName } from "../catalog/catalogUtils";
import { useEffect, useRef, useState } from "react";
import { Gem } from "lucide-react";
import { Button, Checkbox, Input, Select, Textarea } from "../../components/common/Ui";
import { Modal } from "../../components/common/Crud";
import { SmartCombobox } from "../../components/common/SmartCombobox";
import { apiFetch, readStoredSession, useApiInvalidate, useFetch } from "../../lib/api";
import { can } from "../../lib/permissions";
import { useDebouncedValue } from "../../lib/smartSearch";
import { asArray, removeAccents } from "../../lib/utils";
import { catalogImageUrl, currency } from "../shared/helpers";
import "./jewelry-compositions.css";

const changes = [
  "/options",
  "/inventory/compositions",
  "/inventory/movements",
  "/inventory/lots",
  "/inventory/intelligence",
  "/jewelry",
  "/purchases",
  "/dashboard",
];
const forms = { unit: "Joia indivisível", component: "Componente avulso", composed: "Joia composta" };
const actions = {
  purchase: "Compra",
  assemble: "Montagem",
  disassemble: "Desmontagem",
  use: "Atendimento",
  return: "Estorno do atendimento",
  sale: "Venda",
  sale_return: "Devolução",
  adjust: "Ajuste",
};
const dateTime = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short" });
const keyId = (item) => `${item.component_id}:${item.variant_id || 0}`;
const normalizeSearch = (text) =>
  removeAccents(String(text || ""))
    .toLowerCase()
    .trim();

async function mutate(path, method, payload) {
  const response = await apiFetch(path, { method, body: JSON.stringify(payload) });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "Não foi possível salvar.");
  return data;
}

function ItemPicture({ item }) {
  const url = catalogImageUrl(item.image_url || item.photo_url || "");
  return url ? (
    <img className="jewelry-composition-picture" src={url} alt="" loading="lazy" />
  ) : (
    <span className="jewelry-composition-picture jewelry-composition-icon">
      <Gem size={24} aria-hidden="true" />
    </span>
  );
}

function ComponentCards({ components }) {
  return (
    <ul className="jewelry-component-list">
      {components.map((component) => (
        <li key={keyId(component)}>
          <ItemPicture item={component} />
          <div>
            <strong>
              {elegantProductName(component.name)} × {component.quantity}
            </strong>
            <small>{[component.variation_name, component.sku].filter(Boolean).join(" · ")}</small>
          </div>
          <span className={component.available_quantity < component.quantity ? "jewelry-component-shortage" : ""}>
            {component.available_quantity} em estoque
          </span>
        </li>
      ))}
    </ul>
  );
}

export function JewelryCompositionEditor({ item }) {
  const { data, loading, error } = useFetch(`/inventory/compositions?product_id=${item.id}`);
  const [kind, setKind] = useState(item.composition_kind || "unit");
  const [variantId, setVariantId] = useState(String(asArray(item.variants)[0]?.id || ""));
  const [components, setComponents] = useState([]);
  const [favorite, setFavorite] = useState(false);
  const [search, setSearch] = useState("");
  const [message, setMessage] = useState("");
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  const invalidate = useApiInvalidate();
  const user = readStoredSession()?.user || {};
  const viewCost = can(user, "inventory.view_cost");
  const searchTerm = useDebouncedValue(search);
  const registry = useFetch(
    kind === "composed" ? `/jewelry?composition_kind=component&search=${encodeURIComponent(searchTerm)}` : null,
  );
  const recipe = asArray(data).find((row) => Number(row.variant_id || 0) === Number(variantId || 0));

  useEffect(() => {
    setComponents(asArray(recipe?.components));
    setFavorite(Boolean(recipe?.favorite));
  }, [recipe]);

  function update(index, patch) {
    setComponents((rows) => rows.map((row, rowIndex) => (index === rowIndex ? { ...row, ...patch } : row)));
  }

  async function save() {
    setBusy(true);
    setMessage("");
    setSaved(false);
    try {
      await mutate(`/jewelry/${item.id}/composition`, "PUT", {
        kind,
        variant_id: variantId || null,
        favorite,
        components: components.map(({ component_id, variant_id, quantity, allocation_weight }) => ({
          component_id,
          variant_id,
          quantity,
          ...(viewCost ? { allocation_weight } : {}),
        })),
      });
      invalidate(changes);
      setSaved(true);
    } catch (failure) {
      setMessage(failure.message);
    } finally {
      setBusy(false);
    }
  }

  const options = asArray(registry.data).filter(
    (row) => row.id !== item.id && row.composition_kind === "component" && row.status !== "arquivado",
  );
  return (
    <section className="stack jewelry-composition-editor">
      <Select label="Controle da joia" value={kind} onChange={setKind}>
        {Object.entries(forms).map(([value, label]) => (
          <option key={value} value={value}>
            {label}
          </option>
        ))}
      </Select>
      {kind === "composed" && (
        <>
          {asArray(item.variants).length > 0 && (
            <Select
              label="Variação da joia montada"
              value={variantId}
              onChange={(value) => {
                setVariantId(value);
                setMessage("");
              }}
            >
              {asArray(item.variants).map((row) => (
                <option key={row.id} value={row.id}>
                  {row.variation_name || row.sku}
                </option>
              ))}
            </Select>
          )}
          <SmartCombobox
            label="Adicionar componente"
            showVariants
            allowUnavailable
            options={options}
            value=""
            onChange={() => {}}
            onQueryChange={setSearch}
            isDisabled={() => false}
            loading={registry.loading}
            placeholder="Buscar nome, SKU ou categoria"
            getMeta={(row) => [row.category, row.sku].filter(Boolean).join(" · ")}
            onSelect={(row, matchedVariant) => {
              const variant = matchedVariant || (asArray(row.variants).length === 1 ? row.variants[0] : null);
              const part = {
                editor_key: crypto.randomUUID(),
                component_id: row.id,
                variant_id: variant?.id ?? null,
                quantity: 1,
                name: row.name,
                variants: row.variants,
                sku: variant?.sku || row.sku,
                variation_name: variant?.variation_name,
                image_url: variant?.image_url || row.image_url,
              };
              if (components.some((component) => keyId(component) === keyId(part)))
                return setMessage("Este componente já está na composição.");
              setComponents((existing) => [...existing, part]);
              setMessage("");
            }}
          />
          {registry.error && (
            <p className="form-error" role="alert">
              {registry.error}
            </p>
          )}
          {components.map((component, index) => {
            const itemVariants =
              component.variants || options.find((row) => row.id === component.component_id)?.variants || [];
            return (
              <div className="jewelry-composition-editor-row" key={component.editor_key ?? component.id}>
                <div>
                  <strong>{elegantProductName(component.name)}</strong>
                  <small>{[component.variation_name, component.sku].filter(Boolean).join(" · ")}</small>
                </div>
                {itemVariants.length > 1 && (
                  <Select
                    label="Variação do componente"
                    value={String(component.variant_id || "")}
                    onChange={(value) => {
                      const chosen = itemVariants.find((row) => String(row.id) === value);
                      update(index, {
                        variant_id: value ? Number(value) : null,
                        sku: chosen?.sku,
                        variation_name: chosen?.variation_name,
                      });
                    }}
                  >
                    <option value="">Selecione</option>
                    {itemVariants.map((row) => (
                      <option key={row.id} value={row.id}>
                        {[row.variation_name, row.sku].filter(Boolean).join(" · ")}
                      </option>
                    ))}
                  </Select>
                )}
                <Input
                  label="Quantidade"
                  type="number"
                  min={1}
                  max={1000}
                  value={component.quantity}
                  onChange={(value) => update(index, { quantity: value })}
                />
                {viewCost && (
                  <Input
                    label="Peso de rateio (opcional)"
                    type="number"
                    min={1}
                    value={component.allocation_weight ?? ""}
                    onChange={(value) => update(index, { allocation_weight: value })}
                  />
                )}
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => setComponents((rows) => rows.filter((_, rowIndex) => rowIndex !== index))}
                  aria-label={`Remover ${elegantProductName(component.name)}`}
                >
                  Remover
                </Button>
              </div>
            );
          })}
          {!components.length && (
            <p className="field-hint">
              Cadastre os componentes como itens de estoque e selecione as variações usadas nesta joia.
            </p>
          )}
          <Checkbox
            className="jewelry-composition-check"
            checked={favorite}
            onChange={setFavorite}
            label="Marcar como favorita"
          />
        </>
      )}
      {kind === "component" && (
        <p className="field-hint">Este item poderá ser usado avulso em procedimentos ou em diferentes composições.</p>
      )}
      {kind === "composed" && viewCost && (
        <p className="field-hint">
          Preencha o peso dos componentes para definir o rateio padrão. Sem pesos, a compra usa os custos cadastrados.
        </p>
      )}
      {saved && <p role="status">Controle salvo.</p>}
      {(message || error) && (
        <p className="form-error" role="alert">
          {message || error}
        </p>
      )}
      <Button type="button" disabled={busy || loading || Boolean(error)} onClick={save}>
        {busy ? "Salvando…" : "Salvar controle da joia"}
      </Button>
    </section>
  );
}

function OperationDialog({ recipe, kind, onClose, onSaved }) {
  const [quantity, setQuantity] = useState("1");
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const attempted = useRef(null);
  const maximum = kind === "assemble" ? recipe.available_to_assemble : recipe.physical_quantity;
  const title = kind === "assemble" ? "Montar joia" : "Desmontar joia";

  async function save(event) {
    event.preventDefault();
    setError("");
    setBusy(true);
    try {
      const payload = { kind, variant_id: recipe.variant_id, quantity: Number(quantity), reason: reason.trim() };
      const signature = JSON.stringify(payload);
      if (attempted.current?.signature !== signature) {
        attempted.current = { signature, key: crypto.randomUUID() };
      }
      await mutate(`/jewelry/${recipe.product_id}/composition/movements`, "POST", {
        ...payload,
        request_key: attempted.current.key,
      });
      onSaved();
    } catch (failure) {
      setError(failure.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      open
      title={title}
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <form className="stack" onSubmit={save}>
        <p>
          <strong>{recipe.name}</strong>
          {recipe.variation_name && ` · ${recipe.variation_name}`}
        </p>
        <p className="field-hint">{maximum} unidade(s) disponível(is).</p>
        <Input
          label="Quantidade"
          type="number"
          min={1}
          max={maximum}
          step={1}
          required
          value={quantity}
          onChange={setQuantity}
        />
        <Textarea label="Motivo" required maxLength={500} value={reason} onChange={setReason} />
        {error && (
          <p className="form-error" role="alert">
            {error}
          </p>
        )}
        <div className="modal-actions">
          <Button variant="secondary" type="button" disabled={busy} onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" disabled={busy || !reason.trim() || maximum < 1}>
            {busy ? "Registrando…" : title}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

function HistoryDialog({ item, onClose }) {
  const history = useFetch(`/jewelry/${item.product_id || item.id}/composition/history`);
  return (
    <Modal open title={`Histórico · ${elegantProductName(item.name)}`} size="workspace" onClose={onClose}>
      {history.loading && <p role="status">Carregando movimentações…</p>}
      {history.error && (
        <p className="form-error" role="alert">
          {history.error}
        </p>
      )}
      {history.data && !history.data.length && <p>Nenhuma movimentação registrada.</p>}
      <ul className="jewelry-composition-history">
        {asArray(history.data).map((row) => (
          <li key={row.movement_id}>
            <strong>
              {actions[row.kind]} · {row.movement_type === "Saida" ? "Saída" : row.movement_type} de{" "}
              {row.movement_quantity} × {elegantProductName(row.item_name)}
            </strong>
            <span>
              {dateTime.format(new Date(row.created_at))}
              {row.responsible && ` · ${row.responsible}`}
              {row.sku && ` · ${row.sku}`}
            </span>
            {row.batches?.length > 0 && <span>Lotes {row.batches.join(", ")}</span>}
            <span>
              {row.reason}
              {row.supplier && ` · ${row.supplier}`}
              {row.cost_value != null && ` · ${currency.format(row.cost_value)}`}
            </span>
          </li>
        ))}
      </ul>
    </Modal>
  );
}

export function JewelryCompositionWorkspace({ onEdit }) {
  const recipes = useFetch("/inventory/compositions");
  const user = readStoredSession()?.user || {};
  const allowedMove = can(user, "inventory.adjust");
  const allowedEdit = can(user, "inventory.edit");
  const [search, setSearch] = useState("");
  const [operation, setOperation] = useState(null);
  const [history, setHistory] = useState(null);
  const [favorites, setFavorites] = useState(false);
  const [notice, setNotice] = useState("");
  const invalidate = useApiInvalidate();
  const searchTerm = useDebouncedValue(search);
  const components = useFetch(`/jewelry?search=${encodeURIComponent(searchTerm)}`);
  const matches = (row) =>
    normalizeSearch([row.name, row.sku, row.category, row.variation_name].join(" ")).includes(normalizeSearch(search));
  const visible = asArray(recipes.data).filter(
    (row) => (!favorites || row.favorite) && (matches(row) || row.components.some(matches)),
  );
  const inventory = asArray(components.data);
  const parts = inventory.filter((row) => row.composition_kind === "component" && row.status !== "arquivado");

  return (
    <section className="inventory-section-card stack">
      <h2>Composição de joias e componentes</h2>
      <div className="jewelry-composition-toolbar">
        <Input label="Buscar por nome, SKU ou categoria" value={search} onChange={setSearch} />
        <Checkbox
          className="jewelry-composition-check"
          checked={favorites}
          onChange={setFavorites}
          label="Somente favoritas"
        />
      </div>
      {recipes.loading && <p role="status">Carregando composições…</p>}
      {recipes.error && (
        <p className="form-error" role="alert">
          {recipes.error}
        </p>
      )}
      {notice && <p role="status">{notice}</p>}
      <div className="jewelry-composition-grid">
        {visible.map((recipe) => (
          <article className="jewelry-composition-card stack" key={recipe.id}>
            <header>
              <ItemPicture item={recipe} />
              <div>
                <h3>{recipe.name}</h3>
                <p>{[recipe.variation_name, recipe.sku].filter(Boolean).join(" · ")}</p>
              </div>
              {recipe.favorite && (
                <span aria-label="Composição favorita" title="Favorita">
                  ★
                </span>
              )}
            </header>
            <div className="jewelry-composition-status">
              <span>{recipe.physical_quantity} montada(s)</span>
              <strong className={!recipe.available_to_assemble ? "jewelry-component-shortage" : ""}>
                {recipe.available_to_assemble
                  ? `${recipe.available_to_assemble} para montar`
                  : "Componentes insuficientes"}
              </strong>
              {recipe.cost_value != null && <span>Custo {currency.format(recipe.cost_value)}</span>}
            </div>
            <ComponentCards components={recipe.components} />
            <div className="jewelry-composition-toolbar">
              {allowedMove && (
                <Button
                  disabled={!recipe.available_to_assemble}
                  onClick={() => setOperation({ recipe, kind: "assemble" })}
                >
                  Montar
                </Button>
              )}
              {allowedMove && (
                <Button
                  variant="secondary"
                  disabled={!recipe.physical_quantity}
                  onClick={() => setOperation({ recipe, kind: "disassemble" })}
                >
                  Desmontar
                </Button>
              )}
              <Button variant="secondary" onClick={() => setHistory(recipe)}>
                Histórico
              </Button>
              {allowedEdit && inventory.some((row) => row.id === recipe.product_id) && (
                <Button
                  variant="secondary"
                  onClick={() => onEdit(inventory.find((row) => row.id === recipe.product_id))}
                >
                  Editar
                </Button>
              )}
            </div>
          </article>
        ))}
      </div>
      {recipes.data && !visible.length && (
        <p>
          {search || favorites
            ? "Nenhuma composição encontrada."
            : "Edite uma joia no cadastro de estoque para configurar a composição."}
        </p>
      )}
      {!favorites && parts.length > 0 && (
        <>
          <h3>Componentes avulsos</h3>
          <div className="jewelry-composition-grid">
            {parts.map((part) => (
              <article className="jewelry-composition-card stack" key={part.id}>
                <header>
                  <ItemPicture item={part} />
                  <div>
                    <h3>{part.name}</h3>
                    <p>{[part.sku, part.category].filter(Boolean).join(" · ")}</p>
                  </div>
                </header>
                <span>{part.quantity} em estoque</span>
                {asArray(part.variants).length > 1 &&
                  asArray(part.variants).map((row) => (
                    <small key={row.id}>
                      {row.variation_name || row.sku} · {row.quantity} un
                    </small>
                  ))}
                <div className="jewelry-composition-toolbar">
                  <Button variant="secondary" onClick={() => setSearch(part.sku || part.name)}>
                    Ver composições
                  </Button>
                  <Button variant="secondary" onClick={() => setHistory(part)}>
                    Histórico
                  </Button>
                </div>
              </article>
            ))}
          </div>
        </>
      )}
      {operation && (
        <OperationDialog
          {...operation}
          onClose={() => setOperation(null)}
          onSaved={() => {
            invalidate(changes);
            setOperation(null);
            setNotice("Movimentação registrada.");
          }}
        />
      )}
      {history && <HistoryDialog item={history} onClose={() => setHistory(null)} />}
    </section>
  );
}

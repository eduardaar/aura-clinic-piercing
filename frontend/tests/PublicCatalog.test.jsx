import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicBooking, PublicCatalog, PublicCheckout } from "../src/pages/PublicExperience";
import { publicApiFetch } from "../src/lib/api";

const { catalog } = vi.hoisted(() => ({ catalog: { data: null } }));
vi.mock("../src/lib/api", () => ({
  API_ORIGIN: "", usePublicFetch: () => ({ data: catalog.data }),
  publicApiFetch: vi.fn(async () => ({ ok: true, json: async () => ({}) }))
}));
const product = (id, quantity, extra = {}) => ({ id, name: `Joia ${id}`, quantity, sale_value: 100,
  is_catalog_active: 1, is_published: 1, virtual_store_active: 1, category: "Labret", variants: [], ...extra });
beforeEach(() => {
  localStorage.clear();
  publicApiFetch.mockImplementation(async(path,options={})=>{
    const {items=[]}=JSON.parse(options.body || "{}");
    const total=items.reduce((sum,item)=>sum+(item.product_variant_id===21?120:100)*item.quantity,0);
    return {ok:true,json:async()=>path==="/catalog/price-quote"?{valid:true,final_amount:total}:{}};
  });
  window.history.replaceState({}, "", "/catalogo?t=clinica-a&q=joia&material=Titânio");
  catalog.data = { theme: { show_out_of_stock: 0, show_buy_button: 1 }, whatsapp_phone: "71999999999",
    catalogSections: [{ section_type: "featured_products", is_active: 1 }],
    items: [product(1, 0, { material: "Titânio" }), product(2, 3, { material: "Titânio" }), product(3, 0, { status: "arquivado" })] };
});
afterEach(cleanup);
describe("PublicCatalog", () => {
  it("o destino de promoção do banner considera as variantes e permite voltar ao catálogo", async () => {
    window.history.replaceState({}, "", "/catalogo?t=clinica-a&promotion=9");
    catalog.data.items[1].variants = [{ id: 21, quantity: 2, promotion_ids: [9] }];
    catalog.data.banners = [{ image_url: "/uploads/banner.webp", button_link: "/catalogo?promotion=9", button_text: "Ver promoção", is_active: 1 }];
    catalog.data.catalogSections.unshift({ section_type: "hero", is_active: 1 });
    render(<PublicCatalog />);
    expect(screen.getByRole("link", {name:"Ver promoção"})).toHaveAttribute("href","/catalogo?t=clinica-a&promotion=9");
    const products = document.querySelector("#catalog-products");
    expect(products).not.toHaveTextContent("Joia 1");
    expect(products).toHaveTextContent("Joia 2");
    await userEvent.click(screen.getAllByRole("button", {name: "Limpar filtros"})[0]);
    expect(products).toHaveTextContent("Joia 1");
    expect(window.location.search).toBe("?t=clinica-a");
  });

  it("sempre permite limpar categorias mesmo quando Todos não foi cadastrado pela loja", () => {
    catalog.data.catalogSections.unshift({ section_type: "categories", is_active: 1 });
    catalog.data.categories = ["Labret"];
    render(<PublicCatalog />);
    expect(screen.getByRole("button", { name: "Todos", exact: true })).toBeInTheDocument();
  });
  it("Ver todos mantém a categoria da seção e inclui suas joias esgotadas na grade completa", () => {
    catalog.data.catalogSections.unshift({ section_type: "in_stock", category_filter: "Labret", is_active: 1 });
    catalog.data.items.push(product(4, 2, { category: "Argolas", material: "Titânio" }));
    render(<PublicCatalog />);
    expect(document.querySelector("#catalog-products")).toHaveTextContent("Joia 4");
    const link = screen.getByRole("link", { name: "Ver todos", exact: true });
    link.addEventListener("click", (event) => event.preventDefault());
    fireEvent.click(link);
    expect(document.querySelector("#catalog-products")).toHaveTextContent("Joia 1");
    expect(document.querySelector("#catalog-products")).toHaveTextContent("Joia 2");
    expect(document.querySelector("#catalog-products")).not.toHaveTextContent("Joia 4");
  });
  it("resume somente características comuns e conta variações ativas sem listar cores no cartão", () => {
    catalog.data.items[1].color = "natural, bronze, rosa, azul, turquesa, verde, roxo, dourado";
    catalog.data.items[1].variants = Array.from({ length: 11 }, (_, index) => ({ id: index + 100, material: "Titânio ASTM F136", color: `Cor ${index}`, quantity: index ? 1 : 0, is_active: 1 }));
    catalog.data.items[1].variants.push({ id: 999, material: "Aço", is_active: 0 });
    render(<PublicCatalog />);
    const card = screen.getByRole("heading", { name: "Joia 2" }).closest("article");
    expect(card).toHaveTextContent("11 variações");
    expect(card).toHaveTextContent("Titânio ASTM F136");
    expect(card).not.toHaveTextContent("turquesa");
    expect(card).not.toHaveTextContent("sem juros");
    expect(card).not.toHaveTextContent("via Pix");
  });
  it("favoritos persistem por clínica após remontar o catálogo e compra desabilitada esconde carrinho", () => {
    catalog.data.theme.show_buy_button = 0;
    const view = render(<PublicCatalog />);
    const card = screen.getByRole("heading", { name: "Joia 2" }).closest("article");
    fireEvent.click(card.querySelector('button[aria-label="Favoritar"]'));
    expect(card.querySelector('button[aria-label="Remover dos favoritos"]')).toHaveAttribute("aria-pressed", "true");
    expect(screen.queryByRole("button", { name: "Carrinho" })).not.toBeInTheDocument();
    view.unmount();
    render(<PublicCatalog />);
    expect(screen.getByRole("heading", { name: "Joia 2" }).closest("article").querySelector('button[aria-label="Remover dos favoritos"]')).toHaveAttribute("aria-pressed", "true");
  });
  it("Ver todos aponta à listagem completa depois de uma seleção curada, incluindo esgotados", () => {
    catalog.data.catalogSections.unshift({ section_type: "in_stock", is_active: 1 });
    catalog.data.featuredProducts = [{ product_id: 2, is_active: 1 }];
    render(<PublicCatalog />);
    expect(document.querySelectorAll("#catalog-products")).toHaveLength(1);
    expect(document.querySelector("#catalog-products")).toHaveTextContent("Joia 1");
    expect(document.querySelector("#catalog-products")).toHaveTextContent("Joia 2");
    expect(screen.getByRole("link", { name: "Ver todos" })).toHaveAttribute("href", "#catalog-products");
  });
  it("exibe esgotados, protege ocultos e compartilha o produto e a clínica corretos", async () => {
    render(<PublicCatalog />);
    expect(screen.getByRole("heading", { name: "Joia 1" })).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "Joia 3" })).not.toBeInTheDocument();
    const article = screen.getByRole("heading", { name: "Joia 1" }).closest("article");
    const share = article.querySelector('a[href^="https://wa.me/?"]');
    expect(new URL(share.href).searchParams.get("text")).toContain("/catalogo/produto/1?t=clinica-a");
    const contact = article.querySelector('a[href^="https://wa.me/55"]');
    expect(new URL(contact.href).searchParams.get("text")).toContain("Joia 1");
    expect(new URL(contact.href).searchParams.get("text")).toContain("/catalogo/produto/1");
    expect(article.querySelector('a[aria-label="Abrir Joia 1"]').href).toContain("material=Tit");
  });
  it("complementa seleções curadas para permitir descobrir todas as joias publicadas", () => {
    catalog.data.featuredProducts = [{ product_id: 2, is_active: 1 }];
    render(<PublicCatalog />);
    expect(screen.getByRole("heading", { name: "Todas as joias" })).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Joia 1" })).toBeInTheDocument();
  });
  it("permite consultar variação esgotada e abre carrinho da variação disponível nos detalhes", async () => {
    window.history.replaceState({}, "", "/catalogo/produto/2?t=clinica-a&q=joia&variant=21");
    catalog.data.items[1].variants = [{ id: 21, variation_name: "6mm", quantity: 0, sale_value: 120, material: "Titânio" },
      { id: 22, variation_name: "8mm", quantity: 2, sale_value: 150, material: "Titânio" }];
    render(<PublicCatalog />);
    const user = userEvent.setup();
    await user.click(screen.getByRole("combobox"));
    expect(screen.getByRole("option", { name: /6mm/ })).not.toHaveAttribute("data-disabled");
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("button", { name: /Adicionar 1 ao carrinho/ })).not.toBeInTheDocument();
    const contact = screen.getByRole("link", { name: "Consultar disponibilidade pelo WhatsApp" });
    expect(new URL(contact.href).searchParams.get("text")).toContain("Variação: 6mm");
    await user.click(screen.getByRole("combobox"));
    await user.click(screen.getByRole("option", { name: /8mm/ }));
    fireEvent.click(screen.getByRole("button", { name: "Adicionar 1 ao carrinho" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    const stored = JSON.parse(localStorage.getItem("aura-catalog-order:clinica-a"));
    expect(stored[0]).toMatchObject({ id: 2, selected_variant_id: 22, sale_value: 150, quantity: 2 });
    expect(screen.getByRole("link", { name: "Voltar ao catálogo" }).href).toContain("q=joia");
  });
  it("mantém preço e estoque do produto sem variações e ignora pedidos legados de outras clínicas", async () => {
    localStorage.setItem("aura-catalog-order", JSON.stringify([{ id: 999, name: "Outro tenant", sale_value: 999 }]));
    window.history.replaceState({}, "", "/catalogo/produto/2?t=clinica-a");
    render(<PublicCatalog />);
    fireEvent.click(screen.getByRole("button", { name: "Adicionar 1 ao carrinho" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeInTheDocument());
    const stored = JSON.parse(localStorage.getItem("aura-catalog-order:clinica-a"));
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ id: 2, sale_value: 100, quantity: 3 });
    const quantity = screen.getByRole("spinbutton", { name: "Quantidade" });
    fireEvent.change(quantity, { target: { value: "" } });
    expect(quantity.value).toBe("");
    expect(screen.getByRole("button", { name: "Finalizar pedido" })).toBeDisabled();
    expect(screen.queryByRole("link", { name: "Finalizar no site" })).not.toBeInTheDocument();
    expect(screen.getByRole("alert")).toHaveTextContent("Informe quantidades inteiras");
    fireEvent.change(quantity, { target: { value: "4" } });
    expect(screen.getByRole("button", { name: "Finalizar pedido" })).toBeDisabled();
    fireEvent.change(quantity, { target: { value: "2" } });
    expect(screen.queryByRole("link", { name: "Finalizar no site" })).not.toBeInTheDocument();
    expect(await screen.findByRole("link", { name: "Finalizar pedido" })).toBeInTheDocument();
  });
  it("informa produto ausente sem mostrar um produto diferente", () => {
    window.history.replaceState({}, "", "/catalogo/produto/999?t=clinica-a");
    render(<PublicCatalog />);
    expect(screen.getByRole("heading", { name: "Joia indisponível neste catálogo" })).toBeInTheDocument();
  });
});


async function verifyPublicDocumentEditing(input) {
  const user = userEvent.setup();
  await user.type(input, "52998224725");
  expect(input).toHaveValue("52998224725");
  fireEvent.blur(input);
  expect(input).toHaveValue("529.982.247-25");
  input.focus();
  input.setSelectionRange(4, 4);
  await user.keyboard("{Backspace}");
  expect(input).toHaveValue("529982.247-25");
  expect(input.selectionStart).toBe(3);
  input.setSelectionRange(0, 1);
  await user.keyboard("{Delete}");
  expect(input).toHaveValue("29982.247-25");
  await user.clear(input);
  expect(input).toHaveValue("");
  fireEvent.blur(input);
  expect(input).toHaveValue("");
}

describe("campos públicos com documentos e cupons", () => {
  it("checkout permite exclusão de separador, edição do primeiro caractere e limpeza sem restaurar a máscara", async () => {
    window.history.replaceState({}, "", "/comprar?t=clinica-a");
    render(<PublicCheckout />);
    await verifyPublicDocumentEditing(screen.getByLabelText("CPF (opcional)"));
    const coupon = screen.getByPlaceholderText("Cupom de desconto");
    const user = userEvent.setup();
    await user.type(coupon, "aura");
    expect(coupon).toHaveValue("aura");
    fireEvent.blur(coupon);
    expect(coupon).toHaveValue("AURA");
    await user.clear(coupon);
    expect(coupon).toHaveValue("");
  });
  it("agendamento e documento do responsável permitem editar o meio e apagar todo o documento", async () => {
    const scheduled = new Date(Date.now() + 3 * 86_400_000);
    const scheduledDate = scheduled.toISOString().slice(0, 10);
    publicApiFetch.mockResolvedValue({ ok: true, json: async () => ({ slots: [{ time: "10:00" }], dates: [scheduledDate] }) });
    window.history.replaceState({}, "", `/agendar?t=clinica-a&service_id=1&professional_id=1&appointment_date=${scheduledDate}&appointment_time=10:00`);
    catalog.data.services = [{ id: 1, name: "Perfuração", requires_guardian: true, base_price: 100 }];
    catalog.data.professionals = [{ id: 1, name: "Profissional", service_ids: [1] }];
    render(<PublicBooking />);
    await verifyPublicDocumentEditing(screen.getByLabelText("CPF (opcional)"));
    fireEvent.change(screen.getByLabelText("Data de nascimento"), { target: { value: `${scheduled.getUTCFullYear() - 12}-01-01` } });
    await verifyPublicDocumentEditing(screen.getByLabelText("Documento do responsável"));
  });
});


describe("quantidades na compra pública", () => {
  it("bloqueia quantidade apagada ou maior que o estoque e permite continuar após correção", () => {
    window.history.replaceState({}, "", "/comprar?t=clinica-a");
    const order = { ...product(2, 3), qty: "" };
    localStorage.setItem("aura-catalog-order:clinica-a", JSON.stringify([order]));
    let view = render(<PublicCheckout />);
    expect(screen.getByRole("button", { name: "Confirmar compra" })).toBeDisabled();
    expect(screen.getByRole("alert")).toHaveTextContent("Corrija as quantidades");
    expect(screen.getByText(/Quantidade inválida/)).toBeInTheDocument();
    view.unmount();
    localStorage.setItem("aura-catalog-order:clinica-a", JSON.stringify([{ ...order, qty: "4" }]));
    view = render(<PublicCheckout />);
    expect(screen.getByRole("button", { name: "Confirmar compra" })).toBeDisabled();
    view.unmount();
    localStorage.setItem("aura-catalog-order:clinica-a", JSON.stringify([{ ...order, qty: "2" }]));
    render(<PublicCheckout />);
    expect(screen.getByRole("button", { name: "Confirmar compra" })).toBeEnabled();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("atualiza o preço se a promoção vencer e só grava depois de nova confirmação", async () => {
    window.history.replaceState({}, "", "/comprar?t=clinica-a");
    localStorage.setItem("aura-catalog-order:clinica-a", JSON.stringify([{ ...product(2, 3), qty: 1 }]));
    const original = publicApiFetch.getMockImplementation();
    const orders = [];
    let price = 80;
    let quotedCustomer = false;
    publicApiFetch.mockImplementation(async (path, options) => {
      const body = JSON.parse(options.body);
      if (path === "/catalog/price-quote") {
        quotedCustomer ||= body.whatsapp === "11998990001";
        return { ok: true, json: async () => ({ valid: true, original_amount: 100,
          final_amount: price, discount_amount: 100 - price }) };
      }
      orders.push(body);
      return { ok: true, json: async () => ({ id: 5, full_name: body.full_name }) };
    });
    try {
      const user = userEvent.setup();
      render(<PublicCheckout />);
      await screen.findByText("R$ 80,00");
      await user.type(screen.getByRole("textbox", { name: "Nome completo" }), "Cliente QA");
      await user.type(screen.getByRole("textbox", { name: "WhatsApp", exact: true }), "11998990001");
      await user.click(screen.getByRole("checkbox", { name: /Li e aceito/ }));
      await waitFor(() => expect(quotedCustomer).toBe(true));
      price = 100;
      await user.click(screen.getByRole("button", { name: "Confirmar compra" }));
      expect(await screen.findByRole("alert")).toHaveTextContent("O total do pedido mudou");
      expect(orders).toHaveLength(0);
      await user.click(screen.getByRole("button", { name: "Confirmar compra" }));
      await screen.findByRole("heading", { name: "Pedido registrado" });
      expect(orders).toHaveLength(1);
      expect(orders[0].expected_total_cents).toBe(10000);
    } finally {
      publicApiFetch.mockImplementation(original);
    }
  });
});

it("leva pedraria, anodização, quantidade e subtotal do SKU ao WhatsApp da clínica",async()=>{
  window.history.replaceState({},"","/catalogo/produto/2?t=clinica-a");
  localStorage.setItem("aura-catalog-order:clinica-a", JSON.stringify([{...product(4, 3), qty:2}]));
  catalog.data.items[1].variants=["Azul","Rosa"].map((stone_color,i)=>({id:20+i,variation_name:"Labret 8mm",quantity:2,sale_value:120,color:"Dourado,Prata",stone_color}));
  render(<PublicCatalog/>);
  const user=userEvent.setup();
  await user.click(screen.getByLabelText("Cor da pedraria"));
  await user.click(screen.getByRole("option",{name:"Rosa"}));
  await user.click(screen.getByRole("button",{name:"Adicionar 1 ao carrinho"}));
  const link=new URL((await screen.findByRole("link",{name:"Finalizar pedido"})).href);
  expect(link.pathname).toBe("/5571999999999");
  for(const text of ["Rosa","Dourado","Quantidade: 1","Subtotal","120,00","Joia 4","Quantidade: 2","320,00"]) expect(link.searchParams.get("text")).toContain(text);
  expect(JSON.parse(localStorage.getItem("aura-catalog-order:clinica-a"))[1].selected_variant_id).toBe(21);
});

it("mostra foto, preço, subtotal e mantém o WhatsApp sincronizado ao alterar e remover a quantidade",async()=>{
  window.history.replaceState({}, "", "/catalogo/produto/2?t=clinica-a");
  Object.assign(catalog.data.theme,{show_buy_button:0,show_whatsapp_button:1,show_schedule_button:1});
  catalog.data.items[1].images=[{image_url:"/uploads/joia.webp"}];
  render(<PublicCatalog/>);
  const user=userEvent.setup();
  await user.click(screen.getByRole("button",{name:"Adicionar 1 ao carrinho"}));
  expect(screen.getByRole("dialog").querySelector("img")).toHaveAttribute("src","/uploads/joia.webp");
  await user.click(screen.getByRole("button",{name:/Aumentar quantidade de Joia 2/}));
  expect(screen.getByText(/Subtotal.*200,00/)).toBeInTheDocument();
  expect(screen.getByText(/Valor unitário.*100,00/)).toBeInTheDocument();
  const message=()=>new URL(screen.getByRole("link",{name:"Finalizar pedido"}).href).searchParams.get("text");
  expect(message()).toContain("Quantidade: 2");
  await user.click(screen.getByRole("button",{name:/Diminuir quantidade de Joia 2/}));
  expect(message()).toContain("Quantidade: 1");
  await user.click(screen.getByRole("button",{name:"Remover"}));
  expect(screen.queryByRole("link",{name:"Finalizar pedido"})).toBeNull();
});

it("usa a cotação atual nos itens e no total e recusa uma cotação indisponível", async()=>{
  window.history.replaceState({}, "", "/catalogo/produto/2?t=clinica-a");
  publicApiFetch.mockImplementation(async (path, options={})=>{
    if(path!=="/catalog/price-quote") return {ok:true,json:async()=>({})};
    const qty=JSON.parse(options.body).items[0].quantity;
    return {ok:qty===1,json:async()=>qty===1?{valid:true,unit_prices:[125],discount_amount:5,final_amount:120}:{valid:false,error:"Estoque insuficiente"}};
  });
  render(<PublicCatalog/>);
  const user=userEvent.setup();
  await user.click(screen.getByRole("button",{name:"Adicionar 1 ao carrinho"}));
  const link=await screen.findByRole("link",{name:"Finalizar pedido"});
  const message=new URL(link.href).searchParams.get("text");
  expect(message).toMatch(/Valor unitário: .*125,00/);
  expect(message).toMatch(/Total do pedido: .*120,00/);
  await user.click(screen.getByRole("button",{name:/Aumentar quantidade de Joia 2/}));
  await screen.findByText(/Estoque insuficiente/);
  expect(screen.queryByRole("link",{name:"Finalizar pedido"})).toBeNull();
});

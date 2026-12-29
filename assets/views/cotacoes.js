// Cotações: lista, criação, detalhe com itens, envio, resultado, aprovação e pedidos.
import { sb, listar, buscar, criar, atualizar, excluir, rpc, mapaEan, eanDoMapa } from '../api.js?v=20261229e';
import { interpretarResposta, paraNumero } from '../parse-resposta.js';
import * as ui from '../ui.js';

const STATUS_QUE_PERMITE_ENVIO = ['finalizada', 'enviada', 'em_analise'];
const STATUS_QUE_PERMITE_APROVAR = ['enviada', 'em_analise', 'finalizada', 'aprovada'];

// Sugestão de prazo: daqui a 7 dias, 18:00 (horário local).
function prazoPadrao() {
  const d = new Date();
  d.setDate(d.getDate() + 7);
  d.setHours(18, 0, 0, 0);
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T18:00`;
}


// Colunas de apoio da tela interna: estoque, venda média, Curva A e último
// custo do fornecedor (mesma raiz de CNPJ, ex.: 63 + 1192 J SLEIMAN/DAG).
async function carregarColunasItens(cot, itens, envios) {
  const mapa = new Map();
  const skus = [...new Set(itens.map((i) => String(i.sku || '').trim()).filter(Boolean))];
  if (!skus.length) return mapa;
  const emLotes = async (consulta) => {
    const saida = [];
    for (let i = 0; i < skus.length; i += 150) {
      const { data, error } = await consulta(skus.slice(i, i + 150));
      if (error) throw new Error(error.message);
      saida.push(...(data || []));
    }
    return saida;
  };
  const produtos = await emLotes((lote) => sb.from('produtos').select('id, sku').in('sku', lote));
  const idPorSku = new Map(produtos.map((p) => [String(p.sku), p.id]));
  const ids = produtos.map((p) => p.id);
  const emLotesIds = async (consulta) => {
    const saida = [];
    for (let i = 0; i < ids.length; i += 150) {
      const { data, error } = await consulta(ids.slice(i, i + 150));
      if (error) throw new Error(error.message);
      saida.push(...(data || []));
    }
    return saida;
  };
  // Últimos 3 meses fechados (exclui o mês atual).
  const hoje = new Date();
  const meses = [];
  for (let k = 3; k >= 1; k--) {
    const d = new Date(hoje.getFullYear(), hoje.getMonth() - k, 1);
    meses.push({ ano: d.getFullYear(), mes: d.getMonth() + 1, dias: new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate() });
  }
  const diasPeriodo = meses.reduce((s, m) => s + m.dias, 0);
  const [ppe, vendas, curva] = await Promise.all([
    cot.estabelecimento_id && ids.length
      ? emLotesIds((lote) => sb.from('produto_por_estabelecimento').select('produto_id, estoque').eq('loja_id', cot.estabelecimento_id).in('produto_id', lote))
      : Promise.resolve([]),
    cot.estabelecimento_id && ids.length
      ? emLotesIds((lote) => sb.from('produto_vendas_mensais').select('produto_id, ano, mes, quantidade').eq('loja_id', cot.estabelecimento_id).in('produto_id', lote).in('ano', [...new Set(meses.map((m) => m.ano))]).in('mes', meses.map((m) => m.mes)))
      : Promise.resolve([]),
    emLotes((lote) => sb.from('curva_a_holding_geral').select('sku').in('sku', lote)),
  ]);
  const estoquePorId = new Map(ppe.map((r) => [r.produto_id, r.estoque]));
  const vendaPorId = new Map();
  const mesesValidos = new Set(meses.map((m) => `${m.ano}-${m.mes}`));
  for (const v of vendas) {
    if (!mesesValidos.has(`${v.ano}-${v.mes}`)) continue;
    vendaPorId.set(v.produto_id, (vendaPorId.get(v.produto_id) || 0) + Number(v.quantidade || 0));
  }
  const curvaSet = new Set(curva.map((c) => String(c.sku)));
  // Fornecedor de referência: envio mais recente; senão o código gravado na cotação.
  let codigos = [];
  let rotuloFornecedor = '';
  const envio = envios && envios.length ? envios[envios.length - 1] : null;
  let fornecedor = null;
  if (envio && envio.fornecedor_id) {
    const { data } = await sb.from('fornecedores').select('codigo_fornecedor, razao_social, cnpj_cpf').eq('id', envio.fornecedor_id).maybeSingle();
    fornecedor = data;
  }
  if (!fornecedor && cot.fornecedor) {
    const codigo = String(cot.fornecedor).trim().match(/^(\d+)/);
    if (codigo) {
      const { data } = await sb.from('fornecedores').select('codigo_fornecedor, razao_social, cnpj_cpf').eq('codigo_fornecedor', Number(codigo[1])).maybeSingle();
      fornecedor = data;
      if (!fornecedor) codigos = [Number(codigo[1])];
    }
  }
  if (fornecedor) {
    rotuloFornecedor = `${fornecedor.codigo_fornecedor} ${fornecedor.razao_social || ''}`.trim();
    const raiz = String(fornecedor.cnpj_cpf || '').replace(/\D/g, '').slice(0, 8);
    codigos = [Number(fornecedor.codigo_fornecedor)];
    if (raiz.length === 8) {
      const { data } = await sb.from('fornecedores').select('codigo_fornecedor, cnpj_cpf').ilike('cnpj_cpf', `${raiz}%`);
      for (const f of data || []) {
        if (String(f.cnpj_cpf || '').replace(/\D/g, '').startsWith(raiz)) codigos.push(Number(f.codigo_fornecedor));
      }
      codigos = [...new Set(codigos)];
    }
  }
  let entradas = [];
  if (codigos.length) {
    entradas = await emLotes((lote) => sb.from('preco_analises')
      .select('sku, data, loja, loja_id, cod_fornecedor, custo_atual')
      .in('sku', lote).in('cod_fornecedor', codigos)
      .order('data', { ascending: false }).limit(1000));
  }
  const lojaCotacao = { 'b7a4f02e-581b-4e60-9beb-917b9cf7f94c': '01', 'd51d158a-d7c3-4212-a151-95162e36db43': '02', '42ad3c3e-ea4b-4eaa-8a46-86caa79e5a0f': '03', 'e7b34df9-e875-416b-af68-3d63ef3302f2': '04' }[cot.estabelecimento_id] || '';
  const ultimoCusto = new Map();
  for (const e of entradas) {
    const sku = String(e.sku);
    const atual = ultimoCusto.get(sku);
    const mesmaLoja = e.loja_id ? e.loja_id === cot.estabelecimento_id : (String(e.loja || '').match(/\d+/) || [''])[0].padStart(2, '0') === lojaCotacao;
    if (!atual || (mesmaLoja && !atual.mesmaLoja)) ultimoCusto.set(sku, { ...e, mesmaLoja });
  }
  for (const sku of skus) {
    const pid = idPorSku.get(sku);
    mapa.set(sku, {
      estoque: pid ? estoquePorId.get(pid) : null,
      vendaMedia: pid && vendaPorId.has(pid) ? vendaPorId.get(pid) / diasPeriodo : (pid ? 0 : null),
      curvaA: curvaSet.has(sku),
      ultimoCusto: ultimoCusto.get(sku) || null,
    });
  }
  mapa.rotuloFornecedor = rotuloFornecedor;
  mapa.codigosFornecedor = codigos;
  mapa.meses = meses;
  return mapa;
}

export async function lista(raiz, ctx) {
  ctx.setTitulo('Cotações');
  const cots = await listar('cotacoes', { ordem: 'criado_em', asc: false });
  const fornecedor = ctx.perfil.tipo === 'fornecedor';

  const linhas = cots.map((c) => `
    <tr>
      <td class="mono"><a href="#/cotacoes/${c.id}">${ui.esc(c.codigo)}</a></td>
      <td>${ui.esc(c.titulo || '—')}</td>
      <td>${ui.badgeStatus(c.status)}</td>
      <td>${ui.dataBR(c.prazo_resposta)}</td>
      <td>${ui.dataBR(c.criado_em)}</td>
      <td class="acoes"><a class="botao botao-pequeno" href="#/cotacoes/${c.id}">Abrir</a></td>
    </tr>`).join('');

  raiz.innerHTML = `
    <div class="cartao">
      <div class="cartao-topo">
        <h2>${cots.length} cotação(ões)</h2>
        ${ctx.pode('cotacao', 'cadastrar') ? '<a class="botao botao-primario" href="#/cotacoes/nova">Nova cotação</a>' : ''}
      </div>
      ${cots.length ? `<div class="tabela-rolagem"><table>
        <thead><tr>
          <th>Código</th><th>Título</th><th>Status</th><th>Prazo de resposta</th><th>Criada em</th><th></th>
        </tr></thead>
        <tbody>${linhas}</tbody>
      </table></div>` : ui.vazio(fornecedor
        ? 'Nenhuma cotação endereçada a você até agora.'
        : 'Nenhuma cotação cadastrada.')}
    </div>`;
}

export async function nova(raiz, ctx) {
  ctx.setTitulo('Nova cotação');
  if (!ctx.admin) {
    raiz.innerHTML = ui.vazio('Apenas administradores podem criar cotações.');
    return;
  }

  const estabelecimentos = await listar('arm_lojas', { ordem: 'nome' });

  raiz.innerHTML = `
    <div class="cartao">
      <h2>Nova cotação</h2>
      <form id="form-cotacao" class="grade grade-2">
        ${ui.campoTexto('Título', 'titulo', '', { obrigatorio: true, placeholder: 'Ex.: Fixadores — obra 12' })}
        ${ui.campoSelect('Estabelecimento', 'estabelecimento_id',
          estabelecimentos.map((l) => ({ valor: l.id, rotulo: l.nome })), '',
          { vazio: '—', obrigatorio: true })}
        ${ui.campoTexto('Prazo para resposta (data e hora)', 'prazo_resposta', prazoPadrao(), { tipo: 'datetime-local' })}
        ${ui.campoArea('Observação', 'observacao')}
        <div class="linha-acoes campo-largo">
          <button type="submit" class="botao-primario">Criar e abrir</button>
          <a class="botao" href="#/cotacoes">Cancelar</a>
        </div>
      </form>
    </div>`;

  document.getElementById('form-cotacao').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const dados = ui.dadosDoForm(ev.target);
    if (!dados.estabelecimento_id) {
      ui.toast('Escolha o estabelecimento.', 'erro');
      return;
    }
    try {
      const cot = await criar('cotacoes', {
        titulo: dados.titulo,
        prazo_resposta: dados.prazo_resposta
          ? new Date(dados.prazo_resposta).toISOString()
          : null,
        observacao: dados.observacao,
        estabelecimento_id: dados.estabelecimento_id || null,
        criado_por: ctx.perfil.id,
        status: 'rascunho',
      });
      ui.toast(`Cotação ${cot.codigo} criada.`);
      ctx.irPara(`#/cotacoes/${cot.id}`);
    } catch (erro) {
      ui.toast(erro.message, 'erro');
    }
  });
}

export async function detalhe(raiz, ctx) {
  const id = ctx.id;
  const cot = await buscar('cotacoes', id);
  if (!cot) {
    raiz.innerHTML = ui.vazio('Cotação não encontrada ou sem acesso.');
    return;
  }
  ctx.setTitulo(cot.codigo);

  const ehFornecedor = ctx.perfil.tipo === 'fornecedor';
  const itens = await listar('cotacao_itens', { eq: { cotacao_id: id }, ordem: 'ordem' });
  const eans = await mapaEan();
  const envios = await listar('cotacao_envios', {
    eq: { cotacao_id: id },
    select: '*, fornecedores(razao_social, email, whatsapp, contato_nome)',
  });
  const funil = await listar('vw_cotacao_fornecedor_status', { eq: { cotacao_id: id } });
  const ranking = await listar('vw_resultado_cotacao', { eq: { cotacao_id: id } });
  // Quantidade sugerida pelo fornecedor (coluna criada pelo SQL
  // cotacao-quantidade-sugerida.sql). Se a coluna ainda não existir,
  // o detalhe abre do mesmo jeito, com "—" nessa coluna.
  const sugeridaPorRespostaItem = new Map();
  try {
    const idsResposta = [...new Set(ranking.map((r) => r.resposta_item_id).filter(Boolean))];
    for (let i = 0; i < idsResposta.length; i += 150) {
      const { data, error } = await sb.from('cotacao_respostas_itens')
        .select('id, quantidade_sugerida')
        .in('id', idsResposta.slice(i, i + 150));
      if (error) throw new Error(error.message);
      for (const r of data || []) sugeridaPorRespostaItem.set(String(r.id), r.quantidade_sugerida);
    }
  } catch (_) { /* coluna ainda não criada: segue sem ela */ }
  const aprovadas = await listar('cotacoes_aprovadas', {
    eq: { cotacao_id: id },
    select: '*, fornecedores(razao_social)',
  });
  const pedidos = await listar('pedidos_gerados', {
    eq: { cotacao_id: id },
    select: '*, fornecedores(razao_social), pedido_itens(*)',
  });

  const editavel = ctx.admin && cot.status === 'rascunho';
  const podeEditarQtd = ctx.admin && ['rascunho', 'finalizada'].includes(cot.status);
  let colunasItens = new Map();
  let erroColunas = '';
  try { colunasItens = await carregarColunasItens(cot, itens, envios); }
  catch (erro) { erroColunas = erro.message; }
  const pendentes = envios.filter((e) => e.status !== 'respondido');

  const acoesAdmin = ctx.admin ? `
    ${editavel ? '<button type="button" id="btn-item">Adicionar item</button>' : ''}
    ${editavel ? '<button type="button" id="btn-importar">Importar lista</button>' : ''}
    ${editavel ? '<button type="button" class="botao-primario" id="btn-finalizar">Finalizar</button>' : ''}
    ${ctx.admin && STATUS_QUE_PERMITE_ENVIO.includes(cot.status) ? '<button type="button" class="botao-primario" id="btn-enviar">Enviar aos fornecedores</button>' : ''}
    ${ctx.admin && pendentes.length && cot.status !== 'cancelada' ? '<button type="button" id="btn-colar">Colar resposta</button>' : ''}
    ${ctx.admin && STATUS_QUE_PERMITE_APROVAR.includes(cot.status) ? '<button type="button" id="btn-aprovar">Aprovar vencedores</button>' : ''}
    ${ctx.admin && cot.status === 'aprovada' ? '<button type="button" class="botao-primario" id="btn-pedidos">Gerar pedidos</button>' : ''}
    <button type="button" class="botao-perigo" id="btn-excluir">Excluir</button>` : '';

  const envioDoFornecedor = ehFornecedor
    ? envios.find((e) => e.fornecedor_id === ctx.perfil.fornecedor_id)
    : null;

  const botaoResponder = envioDoFornecedor && envioDoFornecedor.status !== 'respondido'
    ? `<div class="destaque" style="margin-top:14px">
         <strong>Você recebeu esta cotação.</strong>
         <p class="sub">Responda pelo link abaixo. Após enviar, não é possível responder de novo.</p>
         <a class="botao botao-primario" target="_blank" rel="noopener"
            href="resposta.html?token=${ui.esc(envioDoFornecedor.token)}">Responder cotação</a>
       </div>`
    : (envioDoFornecedor && envioDoFornecedor.status === 'respondido'
      ? '<div class="destaque" style="margin-top:14px">Resposta registrada. Obrigado!</div>'
      : '');

  const tabelaItens = itens.length ? `
    ${erroColunas ? `<p class="sub">Não foi possível carregar estoque/venda média/Curva A/último custo: ${ui.esc(erroColunas)}</p>` : ''}
    <p class="sub">Venda média/dia dos últimos 3 meses fechados${colunasItens.meses ? ` (${colunasItens.meses.map((m) => `${String(m.mes).padStart(2, '0')}/${m.ano}`).join(', ')})` : ''}. Último custo do fornecedor${colunasItens.rotuloFornecedor ? ` ${ui.esc(colunasItens.rotuloFornecedor)}` : ''}${colunasItens.codigosFornecedor && colunasItens.codigosFornecedor.length > 1 ? ` (mesma raiz de CNPJ: códigos ${colunasItens.codigosFornecedor.join(', ')})` : ''}, preferindo esta loja.${podeEditarQtd ? ' Edite a quantidade no campo Qtd. e saia do campo para salvar.' : ''}</p>
    <div class="tabela-rolagem"><table>
      <thead><tr><th>#</th><th>SKU</th><th>EAN</th><th>Descrição</th><th class="num">Estoque atual</th><th class="num">Venda média/dia</th><th>Curva A</th><th class="num">Último custo deste fornecedor</th><th class="num">Qtd.</th><th>Un.</th>${editavel ? '<th></th>' : ''}</tr></thead>
      <tbody>
        ${itens.map((i) => { const c = colunasItens.get(String(i.sku || '').trim()) || {}; const uc = c.ultimoCusto; return `<tr>
          <td>${ui.esc(i.ordem)}</td>
          <td class="mono">${ui.esc(i.sku || '—')}</td>
          <td class="mono">${ui.esc(eanDoMapa(eans, i.sku))}</td>
          <td>${ui.esc(i.descricao)}</td>
          <td class="num">${c.estoque == null ? '—' : ui.num(c.estoque)}</td>
          <td class="num">${c.vendaMedia == null ? '—' : ui.num(c.vendaMedia)}</td>
          <td>${c.curvaA ? ui.badge('Sim', 'verde') : ui.badge('Não', 'cinza')}</td>
          <td class="num">${uc ? `${ui.brl(uc.custo_atual)}<br><span class="sub">${ui.dataBR(uc.data)} · forn. ${ui.esc(uc.cod_fornecedor)}${uc.mesmaLoja ? '' : ' · outra loja'}</span>` : '—'}</td>
          <td class="num">${podeEditarQtd ? `<input type="number" min="0.0001" step="any" value="${ui.esc(i.quantidade)}" data-editar-qtd="${ui.esc(i.id)}" style="width:90px;text-align:right" aria-label="Quantidade do SKU ${ui.esc(i.sku || '')}">` : ui.num(i.quantidade)}</td>
          <td>${ui.esc(i.unidade)}</td>
          ${editavel ? `<td class="acoes"><button type="button" class="botao-pequeno botao-perigo" data-remover-item="${ui.esc(i.id)}">Remover</button></td>` : ''}
        </tr>`; }).join('')}
      </tbody>
      <tfoot><tr><th colspan="8">Total</th><th class="num" id="total-qtd-itens">${ui.num(itens.reduce((s, i) => s + Number(i.quantidade || 0), 0))}</th><th></th>${editavel ? '<th></th>' : ''}</tr></tfoot>
    </table></div>` : ui.vazio('Nenhum item nesta cotação.');

  const linhasFunil = funil.map((f) => `
    <tr>
      <td>${ui.esc(f.fornecedor)}</td>
      <td>${f.recebeu_email ? ui.badge('sim', 'verde') : ui.badge('não', 'cinza')}</td>
      <td>${f.recebeu_whatsapp ? ui.badge('sim', 'verde') : ui.badge('não', 'cinza')}</td>
      <td>${f.respondeu ? ui.badge('respondeu', 'verde') : ui.badge('aguardando', 'amarelo')}</td>
      <td>${ui.dataHoraBR(f.ultimo_envio_em)}</td>
      <td>${ui.dataHoraBR(f.respondido_em)}</td>
    </tr>`).join('');

  const tabelaFunil = funil.length ? `
    <div class="tabela-rolagem"><table>
      <thead><tr><th>Fornecedor</th><th>E-mail</th><th>WhatsApp</th><th>Situação</th><th>Último envio</th><th>Respondeu em</th></tr></thead>
      <tbody>${linhasFunil}</tbody>
    </table></div>` : ui.vazio('Nenhum envio registrado ainda.');

  const agrupado = agruparRanking(ranking);
  const tabelaResultado = agrupado.length ? agrupado.map(([item, ofertas]) => `
    <div class="cartao" style="box-shadow:none">
      <h3>${ui.esc(item.sku || '')} ${ui.esc(item.descricao)}</h3>
      <p class="sub">Quantidade: ${ui.num(item.quantidade)} ${ui.esc(item.unidade)}</p>
      <div class="tabela-rolagem"><table>
        <thead><tr><th>Pos.</th><th>Fornecedor</th><th class="num">Valor unit.</th><th class="num">Quantidade sugerida</th><th class="num">Total</th></tr></thead>
        <tbody>${ofertas.map((o) => `
          <tr class="${o.posicao === 1 ? 'vencedor' : ''}">
            <td class="${o.posicao === 1 ? 'pos-1' : ''}">${ui.esc(o.posicao)}º</td>
            <td>${ui.esc(o.fornecedor || '—')}</td>
            <td class="num">${ui.brl(o.valor_unitario)}</td>
            <td class="num">${sugeridaPorRespostaItem.get(String(o.resposta_item_id)) == null ? '—' : ui.num(sugeridaPorRespostaItem.get(String(o.resposta_item_id)))}</td>
            <td class="num">${ui.brl(o.valor_total)}</td>
          </tr>`).join('')}
        </tbody>
      </table></div>
    </div>`).join('') : ui.vazio('Nenhuma resposta recebida ainda.');

  const tabelaAprovadas = aprovadas.length ? `
    <div class="tabela-rolagem"><table>
      <thead><tr><th>SKU</th><th>EAN</th><th>Descrição</th><th class="num">Qtd.</th><th>Un.</th><th>Fornecedor</th><th class="num">Custo unit.</th><th class="num">Total</th></tr></thead>
      <tbody>
        ${aprovadas.map((a) => `<tr>
          <td class="mono">${ui.esc(a.sku || '—')}</td>
          <td class="mono">${ui.esc(eanDoMapa(eans, a.sku))}</td>
          <td>${ui.esc(a.descricao)}</td>
          <td class="num">${ui.num(a.quantidade)}</td>
          <td>${ui.esc(a.unidade)}</td>
          <td>${ui.esc(a.fornecedores?.razao_social || '—')}</td>
          <td class="num">${ui.brl(a.valor_de_custo_do_fornecedor)}</td>
          <td class="num">${ui.brl(a.valor_total)}</td>
        </tr>`).join('')}
      </tbody>
      <tfoot><tr>
        <th colspan="7">Total aprovado</th>
        <th class="num">${ui.brl(aprovadas.reduce((s, a) => s + Number(a.valor_total || 0), 0))}</th>
      </tr></tfoot>
    </table></div>` : ui.vazio('Nenhuma aprovação registrada.');

  const tabelaPedidos = pedidos.length ? `
    <div class="tabela-rolagem"><table>
      <thead><tr><th>Pedido</th><th>Fornecedor</th><th class="num">Itens</th><th class="num">Total</th><th>Status</th><th>Data</th></tr></thead>
      <tbody>
        ${pedidos.map((p) => `<tr>
          <td class="mono">${ui.esc(p.numero)}</td>
          <td>${ui.esc(p.fornecedores?.razao_social || '—')}</td>
          <td class="num">${(p.pedido_itens || []).length}</td>
          <td class="num">${ui.brl(p.valor_total)}</td>
          <td>${ui.badgeStatus(p.status)}</td>
          <td>${ui.dataBR(p.data_pedido)}</td>
        </tr>`).join('')}
      </tbody>
    </table></div>` : ui.vazio('Nenhum pedido gerado.');

  raiz.innerHTML = `
    <div class="cartao">
      <div class="cartao-topo">
        <div>
          <h2>${ui.esc(cot.titulo || 'Sem título')} ${ui.badgeStatus(cot.status)}</h2>
          <p class="sub mono">${ui.esc(cot.codigo)} · criada em ${ui.dataBR(cot.criado_em)}
            ${cot.prazo_resposta ? ` · prazo de resposta ${ui.dataHoraBR(cot.prazo_resposta)}` : ''}</p>
        </div>
        <div class="linha-acoes">${acoesAdmin}</div>
      </div>
      ${cot.observacao ? `<p>${ui.esc(cot.observacao)}</p>` : ''}
      ${botaoResponder}
    </div>

    <div class="cartao">
      <h2>Itens (${itens.length})</h2>
      ${tabelaItens}
    </div>

    <div class="cartao">
      <h2>Envios e respostas</h2>
      ${tabelaFunil}
    </div>

    <div class="cartao">
      <h2>Resultado por menor custo</h2>
      ${tabelaResultado}
    </div>

    <div class="cartao">
      <h2>Cotação aprovada</h2>
      ${tabelaAprovadas}
    </div>

    <div class="cartao">
      <h2>Pedidos gerados</h2>
      ${tabelaPedidos}
      ${pedidos.length ? '<a class="botao" href="#/pedidos">Ver todos os pedidos</a>' : ''}
    </div>`;

  // ---------- ações ----------
  const botao = (sel) => raiz.querySelector(sel);

  if (botao('#btn-item')) botao('#btn-item').addEventListener('click', () => modalNovoItem(cot, ctx));
  if (botao('#btn-importar')) botao('#btn-importar').addEventListener('click', () => modalImportarLista(cot, ctx));

  for (const campo of raiz.querySelectorAll('[data-editar-qtd]')) {
    campo.addEventListener('change', async () => {
      const quantidade = Number(String(campo.value).replace(',', '.'));
      if (!Number.isFinite(quantidade) || quantidade <= 0) {
        ui.toast('Quantidade inválida: informe um valor maior que zero.', 'erro');
        ctx.recarregar();
        return;
      }
      campo.disabled = true;
      try {
        await atualizar('cotacao_itens', campo.dataset.editarQtd, { quantidade });
        const item = itens.find((i) => i.id === campo.dataset.editarQtd);
        if (item) item.quantidade = quantidade;
        const total = raiz.querySelector('#total-qtd-itens');
        if (total) total.textContent = ui.num(itens.reduce((s, i) => s + Number(i.quantidade || 0), 0));
        ui.toast('Quantidade atualizada.');
      } catch (erro) { ui.toast(erro.message, 'erro'); ctx.recarregar(); }
      finally { campo.disabled = false; }
    });
  }

  for (const b of raiz.querySelectorAll('[data-remover-item]')) {
    b.addEventListener('click', async () => {
      if (!window.confirm('Remover este item?')) return;
      try {
        await excluir('cotacao_itens', b.dataset.removerItem);
        ui.toast('Item removido.');
        ctx.recarregar();
      } catch (erro) { ui.toast(erro.message, 'erro'); }
    });
  }

  if (botao('#btn-finalizar')) {
    botao('#btn-finalizar').addEventListener('click', async () => {
      if (!itens.length) return ui.toast('Adicione ao menos um item antes de finalizar.', 'erro');
      try {
        await atualizar('cotacoes', cot.id, {
          status: 'finalizada',
          finalizada_em: new Date().toISOString(),
        });
        ui.toast('Cotação finalizada. Agora você pode enviar aos fornecedores.');
        ctx.recarregar();
      } catch (erro) { ui.toast(erro.message, 'erro'); }
    });
  }

  if (botao('#btn-enviar')) botao('#btn-enviar').addEventListener('click', () => modalEnvio(cot, ctx));
  if (botao('#btn-colar')) {
    botao('#btn-colar').addEventListener('click', () => modalColarResposta(cot, ctx, pendentes, itens, eans));
  }
  if (botao('#btn-aprovar')) botao('#btn-aprovar').addEventListener('click', () => modalAprovacao(cot, ctx, agrupado, eans));

  if (botao('#btn-pedidos')) {
    botao('#btn-pedidos').addEventListener('click', async () => {
      try {
        const res = await rpc('fn_gerar_pedidos', { p_cotacao_id: cot.id });
        const numeros = (res.pedidos || []).map((p) => p.numero).join(', ');
        ui.toast(numeros ? `Pedidos gerados: ${numeros}` : 'Nenhum pedido novo.');
        ctx.recarregar();
      } catch (erro) { ui.toast(erro.message, 'erro'); }
    });
  }

  if (botao('#btn-excluir')) {
    botao('#btn-excluir').addEventListener('click', async () => {
      if (!window.confirm(`Excluir a cotação ${cot.codigo}? Esta ação não pode ser desfeita.`)) return;
      try {
        await excluir('cotacoes', cot.id);
        ui.toast('Cotação excluída.');
        ctx.irPara('#/cotacoes');
      } catch (erro) { ui.toast(erro.message, 'erro'); }
    });
  }
}

// ---------- modais ----------

function modalNovoItem(cot, ctx) {
  const { fechar, corpo } = ui.modal({
    titulo: 'Adicionar item',
    corpo: `
      <form id="form-item" class="grade grade-2">
        ${ui.campoTexto('SKU', 'sku', '', { placeholder: 'opcional' })}
        ${ui.campoTexto('Descrição', 'descricao', '', { obrigatorio: true })}
        ${ui.campoTexto('Quantidade', 'quantidade', '1', { tipo: 'number', step: '0.0001', min: '0', obrigatorio: true })}
        ${ui.campoTexto('Unidade', 'unidade', 'un', { obrigatorio: true })}
        <div class="linha-acoes campo-largo">
          <button type="submit" class="botao-primario">Adicionar</button>
          <button type="button" id="cancelar">Cancelar</button>
        </div>
      </form>`,
  });

  corpo.querySelector('#cancelar').addEventListener('click', fechar);
  corpo.querySelector('#form-item').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const d = ui.dadosDoForm(ev.target);
    try {
      const existentes = await listar('cotacao_itens', { eq: { cotacao_id: cot.id }, ordem: 'ordem' });
      const ordem = existentes.reduce((m, i) => Math.max(m, i.ordem || 0), 0) + 1;
      await criar('cotacao_itens', {
        cotacao_id: cot.id,
        sku: d.sku,
        descricao: d.descricao,
        quantidade: d.quantidade,
        unidade: d.unidade,
        ordem,
      });
      fechar();
      ui.toast('Item adicionado.');
      ctx.recarregar();
    } catch (erro) { ui.toast(erro.message, 'erro'); }
  });
}

async function modalImportarLista(cot, ctx) {
  const linhas = await listar('lista_de_produtos', {});
  const listas = [...new Set(linhas.map((l) => l.lista))].sort();

  if (!listas.length) {
    ui.toast('Nenhuma lista importada. Vá em Listas e envie uma planilha primeiro.', 'erro');
    return;
  }

  const { fechar, corpo } = ui.modal({
    titulo: 'Importar lista para a cotação',
    corpo: `
      <p class="sub">Os itens da lista são copiados para esta cotação e os SKUs são sincronizados na tabela de produtos.</p>
      <form id="form-importar">
        ${ui.campoSelect('Lista', 'lista', listas.map((l) => ({ valor: l, rotulo: l })), listas[0])}
        <div class="linha-acoes">
          <button type="submit" class="botao-primario">Importar</button>
          <button type="button" id="cancelar">Cancelar</button>
        </div>
      </form>`,
  });

  corpo.querySelector('#cancelar').addEventListener('click', fechar);
  corpo.querySelector('#form-importar').addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const lista = ev.target.lista.value;
    try {
      const res = await rpc('fn_importar_lista_para_cotacao', {
        p_cotacao_id: cot.id,
        p_lista: lista,
      });
      fechar();
      ui.toast(`${res.itens_importados} item(ns) importado(s).`);
      ctx.recarregar();
    } catch (erro) { ui.toast(erro.message, 'erro'); }
  });
}


// Busca de fornecedor no envio: código, CNPJ/CPF e descrição (sem acento).
const normalizaBusca = (s) => String(s ?? '').toLowerCase().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').trim();
const soDigitosBusca = (s) => String(s ?? '').replace(/\D/g, '');

// Todos os fornecedores ativos, paginando: a lista passa de 4 mil e uma
// consulta só devolve as primeiras 1.000 linhas.
async function listarFornecedoresAtivos() {
  const todos = [];
  const pagina = 1000;
  for (let inicio = 0; ; inicio += pagina) {
    const { data, error } = await sb.from('fornecedores')
      .select('id, codigo_fornecedor, cnpj_cpf, razao_social, nome_fantasia, contato_nome, email, whatsapp')
      .eq('ativo', true)
      .order('razao_social')
      .range(inicio, inicio + pagina - 1);
    if (error) throw new Error(error.message);
    todos.push(...(data || []));
    if (!data || data.length < pagina) break;
  }
  // Contato de envio: o WhatsApp do vendedor fica em fornecedor_contatos
  // (cargo VENDEDOR), não em fornecedores.whatsapp — sem isto o envio por
  // WhatsApp caía em "sem número" mesmo com vendedor salvo (ex.: 63 Cintia).
  // Com mais de um vendedor, não escolhe sozinho: mostra os nomes e deixa
  // o link para copiar, para não mandar para o vendedor errado.
  try {
    const contatos = [];
    for (let inicio = 0; ; inicio += pagina) {
      const { data, error } = await sb.from('fornecedor_contatos')
        .select('fornecedor_id, cargo, nome, whatsapp, email')
        .eq('cargo', 'VENDEDOR')
        .order('criado_em')
        .range(inicio, inicio + pagina - 1);
      if (error) throw new Error(error.message);
      contatos.push(...(data || []));
      if (!data || data.length < pagina) break;
    }
    const porFornecedor = new Map();
    for (const c of contatos) {
      if (!porFornecedor.has(c.fornecedor_id)) porFornecedor.set(c.fornecedor_id, []);
      porFornecedor.get(c.fornecedor_id).push(c);
    }
    for (const f of todos) {
      const vendedores = porFornecedor.get(f.id) || [];
      f.vendedores = vendedores;
      if (vendedores.length === 1) {
        const v = vendedores[0];
        if (!String(f.contato_nome || '').trim()) f.contato_nome = v.nome || '';
        if (!String(f.whatsapp || '').trim()) f.whatsapp = v.whatsapp || '';
        if (!String(f.email || '').trim()) f.email = v.email || '';
      } else if (vendedores.length > 1 && !String(f.contato_nome || '').trim()) {
        f.contato_nome = `${vendedores.map((v) => v.nome).filter(Boolean).join(' / ')} (${vendedores.length} vendedores)`;
      }
    }
  } catch (_) {
    // Sem acesso aos contatos, segue com os dados de fornecedores.
  }
  return todos;
}

async function modalEnvio(cot, ctx) {
  const forns = await listarFornecedoresAtivos();
  if (!forns.length) {
    ui.toast('Cadastre fornecedores antes de enviar.', 'erro');
    return;
  }

  const { fechar, corpo } = ui.modal({
    titulo: `Enviar ${cot.codigo}`,
    largura: '760px',
    corpo: `
      <p class="sub">Marque os fornecedores e o canal. Ao clicar em <strong>Preparar envios</strong>, o sistema gera para cada fornecedor um link único da página HTML de preenchimento da cotação (resposta.html, publicada no GitHub) e registra o envio. No canal WhatsApp, o botão abre a conversa do vendedor já com a mensagem e o link.</p>
      <div class="grade grade-2" style="margin-bottom:14px">
        <label class="campo">
          <span>Como escolher os fornecedores</span>
          <select id="origem">
            <option value="manual">Manual — marco na lista abaixo</option>
            <option value="tabela">Pela tabela produto × fornecedor</option>
          </select>
        </label>
        <div id="cobertura" class="sub" style="align-self:end"></div>
      </div>
      <div class="grade grade-3" style="margin-bottom:8px">
        <label class="campo">
          <span>Código</span>
          <input id="busca-codigo" inputmode="numeric" placeholder="Código exato" autocomplete="off">
        </label>
        <label class="campo">
          <span>CNPJ/CPF</span>
          <input id="busca-cnpj" inputmode="numeric" placeholder="Só números ou formatado" autocomplete="off">
        </label>
        <label class="campo">
          <span>Descrição</span>
          <input id="busca-descricao" placeholder="Razão social ou nome fantasia" autocomplete="off">
        </label>
      </div>
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;margin-bottom:8px">
        <span id="resultado-busca" class="sub"></span>
        <button type="button" class="botao-pequeno" id="limpar-busca">Limpar pesquisa</button>
      </div>
      <div class="tabela-rolagem"><table>
        <thead><tr><th></th><th>Código</th><th>Fornecedor</th><th>CNPJ/CPF</th><th>Contato</th><th>E-mail</th><th>WhatsApp</th></tr></thead>
        <tbody id="lista-fornecedores"></tbody>
      </table></div>
      <div class="grade grade-2" style="margin-top:14px">
        ${ui.campoSelect('Canal', 'canal', [
          { valor: 'email', rotulo: 'E-mail' },
          { valor: 'whatsapp', rotulo: 'WhatsApp' },
        ], 'whatsapp')}
      </div>
      <div class="linha-acoes">
        <button type="button" class="botao-primario" id="preparar">Preparar envios</button>
        <button type="button" id="fechar-modal">Fechar</button>
      </div>
      <div id="saida"></div>`,
  });

  corpo.querySelector('#fechar-modal').addEventListener('click', fechar);

  // Seleção guardada fora da tabela: filtrar não desmarca quem já foi marcado.
  const selecionados = new Set();
  const buscaCodigo = corpo.querySelector('#busca-codigo');
  const buscaCnpj = corpo.querySelector('#busca-cnpj');
  const buscaDescricao = corpo.querySelector('#busca-descricao');
  const listaFornecedores = corpo.querySelector('#lista-fornecedores');
  const resultadoBusca = corpo.querySelector('#resultado-busca');

  const filtrados = () => {
    const codigo = buscaCodigo.value.trim().replace(/^0+(?=\d)/, '');
    const cnpj = soDigitosBusca(buscaCnpj.value);
    const termos = normalizaBusca(buscaDescricao.value).split(/[\s%]+/).filter(Boolean);
    return forns.filter((f) => {
      if (codigo && String(f.codigo_fornecedor ?? '').trim().replace(/^0+(?=\d)/, '') !== codigo) return false;
      if (cnpj && !soDigitosBusca(f.cnpj_cpf).includes(cnpj)) return false;
      if (termos.length) {
        const descricao = normalizaBusca(`${f.razao_social || ''} ${f.nome_fantasia || ''}`);
        if (!termos.every((termo) => descricao.includes(termo))) return false;
      }
      return true;
    });
  };

  let totalEncontrados = 0;
  let totalMostrados = 0;
  const atualizarResultado = () => {
    resultadoBusca.textContent = `${totalEncontrados} fornecedor(es) encontrado(s) de ${forns.length}`
      + (totalEncontrados > totalMostrados ? ` — mostrando os primeiros ${totalMostrados}, refine a pesquisa.` : '.')
      + (selecionados.size ? ` ${selecionados.size} selecionado(s).` : '');
  };

  const desenharFornecedores = () => {
    const lista = filtrados();
    totalEncontrados = lista.length;
    const mostrar = lista.slice(0, 200);
    listaFornecedores.innerHTML = mostrar.length ? mostrar.map((f) => `<tr>
            <td><input type="checkbox" name="forn" value="${ui.esc(f.id)}"${selecionados.has(f.id) ? ' checked' : ''}></td>
            <td class="mono">${ui.esc(f.codigo_fornecedor || '—')}</td>
            <td>${ui.esc(f.razao_social)}${f.nome_fantasia && f.nome_fantasia !== f.razao_social ? `<div class="sub">${ui.esc(f.nome_fantasia)}</div>` : ''}</td>
            <td class="mono">${ui.esc(f.cnpj_cpf || '—')}</td>
            <td>${ui.esc(f.contato_nome || '—')}</td>
            <td>${ui.esc(f.email || '—')}</td>
            <td>${ui.esc(f.whatsapp || '—')}</td>
          </tr>`).join('')
      : '<tr><td colspan="7">Nenhum fornecedor encontrado para esta pesquisa.</td></tr>';
    totalMostrados = mostrar.length;
    atualizarResultado();
    for (const cb of listaFornecedores.querySelectorAll('input[name="forn"]')) {
      cb.addEventListener('change', () => {
        if (cb.checked) selecionados.add(cb.value);
        else selecionados.delete(cb.value);
        atualizarResultado();
      });
    }
  };

  for (const campo of [buscaCodigo, buscaCnpj, buscaDescricao]) {
    campo.addEventListener('input', desenharFornecedores);
  }
  corpo.querySelector('#limpar-busca').addEventListener('click', () => {
    buscaCodigo.value = '';
    buscaCnpj.value = '';
    buscaDescricao.value = '';
    desenharFornecedores();
    buscaCodigo.focus();
  });
  desenharFornecedores();

  const origem = corpo.querySelector('#origem');
  const cobertura = corpo.querySelector('#cobertura');

  origem.addEventListener('change', async () => {
    if (origem.value !== 'tabela') {
      cobertura.textContent = '';
      return;
    }
    cobertura.textContent = 'Consultando a tabela de vínculos…';
    try {
      const res = await rpc('fn_fornecedores_da_cotacao', { p_cotacao_id: cot.id });
      selecionados.clear();
      for (const f of res.fornecedores || []) selecionados.add(f.fornecedor_id);
      desenharFornecedores();

      const semFornecedor = res.itens_sem_fornecedor || [];
      const comFornecedor = (res.total_itens || 0) - semFornecedor.length;
      let texto = `${(res.fornecedores || []).length} fornecedor(es) marcado(s) — cobrem ${comFornecedor} de ${res.total_itens} item(ns).`;
      if (semFornecedor.length) texto += ` Sem fornecedor cadastrado: ${semFornecedor.join(', ')}.`;
      if (!(res.fornecedores || []).length) texto = 'Nenhum fornecedor vinculado aos itens desta cotação.';
      cobertura.textContent = texto;

      if (!(res.fornecedores || []).length) {
        ui.toast('Nenhum fornecedor vinculado aos itens desta cotação.', 'erro');
      }
    } catch (erro) {
      cobertura.textContent = '';
      ui.toast(erro.message, 'erro');
    }
  });

  corpo.querySelector('#preparar').addEventListener('click', async (ev) => {
    const marcados = [...selecionados];
    const canal = corpo.querySelector('select[name="canal"]').value;
    if (!marcados.length) return ui.toast('Selecione ao menos um fornecedor.', 'erro');

    ev.target.disabled = true;
    ev.target.textContent = 'Preparando…';

    try {
      for (const fornecedorId of marcados) {
        await rpc('fn_registrar_envio', {
          p_cotacao_id: cot.id,
          p_fornecedor_id: fornecedorId,
          p_canal: canal,
          p_status: 'enviado',
        });
      }

      const envios = await listar('cotacao_envios', {
        eq: { cotacao_id: cot.id, canal },
        select: '*, fornecedores(razao_social, email, whatsapp, contato_nome)',
      });

      const selecionados = envios.filter((e) => marcados.includes(e.fornecedor_id));
      // Dados de contato mesclados com o vendedor (fornecedor_contatos):
      // é daqui que sai o número do WhatsApp e o nome da saudação.
      const fornPorId = new Map(forns.map((f) => [f.id, f]));
      const dadosForn = (e) => fornPorId.get(e.fornecedor_id) || e.fornecedores || {};
      const mensagem = (e) => {
        const f = dadosForn(e);
        const link = ui.linkPublico(e.token);
        return [
          `Olá${f.contato_nome ? ` ${f.contato_nome}` : ''}!`,
          'Segue cotação do sistema Cota-Certa da JMarySystems.',
          '',
          `Cotação ${cot.codigo}${cot.titulo ? ` — ${cot.titulo}` : ''}.`,
          cot.prazo_resposta ? `Prazo para resposta: ${ui.dataHoraBR(cot.prazo_resposta)}.` : '',
          'Preencha a cotação neste link:',
          link,
          '',
          'Qualquer dúvida, é só contactar por email ou whatsapp.',
        ].filter(Boolean).join('\n');
      };

      corpo.querySelector('#saida').innerHTML = `
        <h3 style="margin-top:18px">Envios registrados</h3>
        <div class="tabela-rolagem"><table>
          <thead><tr><th>Fornecedor</th><th>Link de resposta</th><th>Abrir canal</th></tr></thead>
          <tbody>
            ${selecionados.map((e) => {
              const f = dadosForn(e);
              const texto = mensagem(e);
              const link = ui.linkPublico(e.token);
              const wa = ui.linkWhatsapp(f.whatsapp, texto);
              const em = ui.linkEmail(f.email, `Cotação ${cot.codigo}`, texto);
              const gm = ui.linkGmail(f.email, `Cotação ${cot.codigo}`, texto);
              const ol = ui.linkOutlook(f.email, `Cotação ${cot.codigo}`, texto);
              const rotuloForn = [f.codigo_fornecedor, f.razao_social || e.fornecedores?.razao_social]
                .filter(Boolean).join(' ');
              return `<tr>
                <td>${ui.esc(rotuloForn || '—')}${f.contato_nome ? `<div class="sub">${ui.esc(f.contato_nome)}${canal === 'whatsapp' && f.whatsapp ? ` · ${ui.esc(f.whatsapp)}` : ''}</div>` : ''}</td>
                <td><a href="${ui.esc(link)}" target="_blank" rel="noopener" style="word-break:break-all">${ui.esc(link)}</a>
                    <div style="margin-top:6px"><button type="button" class="botao-pequeno" data-copiar="${ui.esc(link)}">Copiar link</button></div></td>
                <td class="linha-acoes">
                  ${canal === 'whatsapp'
                    ? (wa ? `<a class="botao botao-pequeno botao-primario" target="_blank" rel="noopener" href="${ui.esc(wa)}">Enviar pelo WhatsApp</a>` : '<span class="sub">sem número — copie o link e envie</span>')
                    : (f.email
                      ? `<a class="botao botao-pequeno botao-primario" target="_blank" rel="noopener" href="${ui.esc(gm)}">Gmail</a>
                         <a class="botao botao-pequeno" target="_blank" rel="noopener" href="${ui.esc(ol)}">Outlook</a>
                         <a class="botao botao-pequeno" target="_blank" rel="noopener" href="${ui.esc(em)}">Outro</a>`
                      : '<span class="sub">sem e-mail — copie o link e envie</span>')}
                </td>
              </tr>`;
            }).join('')}
          </tbody>
        </table></div>
        <p class="sub">Clique em <strong>Enviar pelo WhatsApp</strong> para abrir a conversa do vendedor já com a mensagem e o link HTML de preenchimento — é só enviar. O fornecedor preenche os valores na página e a resposta volta para esta cotação. O status fica como <em>enviado</em> e vira <em>lido</em> quando o fornecedor abre o link.</p>`;

      for (const b of corpo.querySelectorAll('[data-copiar]')) {
        b.addEventListener('click', async () => {
          try {
            await navigator.clipboard.writeText(b.dataset.copiar);
            ui.toast('Link copiado.');
          } catch (_) {
            window.prompt('Copie o link:', b.dataset.copiar);
          }
        });
      }

      ui.toast('Envios registrados.');
      ctx.recarregar();
    } catch (erro) {
      ui.toast(erro.message, 'erro');
    } finally {
      ev.target.disabled = false;
      ev.target.textContent = 'Preparar envios';
    }
  });
}

// ---------------------------------------------------------------------
// Resposta colada de uma mensagem (WhatsApp, e-mail, bilhete)
// ---------------------------------------------------------------------
function modalColarResposta(cot, ctx, pendentes, itens, eans) {
  const itensComEan = itens.map((i) => ({
    ...i,
    cotacao_item_id: i.id,
    ean: eans.get(String(i.sku ?? '').trim().toUpperCase()) || '',
  }));

  const opcoes = pendentes.map((e) => ({
    valor: e.fornecedor_id,
    rotulo: e.fornecedores?.razao_social || 'Fornecedor',
  }));

  const { fechar, corpo } = ui.modal({
    titulo: `Colar resposta — ${cot.codigo}`,
    largura: '780px',
    corpo: `
      <p class="sub">Cole a mensagem que o fornecedor enviou. Cada linha precisa do SKU (ou EAN) e do valor —
        por exemplo <span class="mono">77 = 56,00</span>; use <span class="mono">66 indisponível</span> para o que ele não fornece.</p>
      <div class="grade grade-2">
        ${ui.campoSelect('Fornecedor', 'fornecedor_id', opcoes, opcoes[0].valor, { obrigatorio: true })}
      </div>
      <label class="campo">
        <span>Mensagem recebida</span>
        <textarea name="mensagem" rows="5" placeholder="77 = 56,00&#10;543 = 7,00&#10;66 indisponível"></textarea>
      </label>
      <div class="linha-acoes">
        <button type="button" class="botao-primario" id="interpretar">Interpretar</button>
        <button type="button" id="cancelar">Cancelar</button>
      </div>
      <div id="previa"></div>`,
  });

  const fornecedorSelect = corpo.querySelector('select[name="fornecedor_id"]');
  const mensagem = corpo.querySelector('textarea[name="mensagem"]');
  const previa = corpo.querySelector('#previa');

  corpo.querySelector('#cancelar').addEventListener('click', fechar);

  corpo.querySelector('#interpretar').addEventListener('click', () => {
    const texto = mensagem.value.trim();
    if (!texto) return ui.toast('Cole a mensagem do fornecedor.', 'erro');

    const res = interpretarResposta(texto, itensComEan);

    if (!res.linhas.length) {
      previa.innerHTML = '<div class="aviso">Não encontrei nenhum item. Use o SKU ou o EAN seguido do valor, uma linha por item.</div>';
      return;
    }

    previa.innerHTML = `
      <h3 style="margin-top:18px">Confira antes de registrar</h3>
      <div class="tabela-rolagem"><table>
        <thead><tr><th>SKU</th><th>EAN</th><th>Descrição</th><th class="num">Qtd.</th><th class="num">Valor unit.</th><th>Fornecer</th></tr></thead>
        <tbody>
          ${res.linhas.map((l) => `<tr>
            <td class="mono">${ui.esc(l.item.sku || '—')}</td>
            <td class="mono">${ui.esc(l.item.ean || '—')}</td>
            <td>${ui.esc(l.item.descricao)}</td>
            <td class="num">${ui.num(l.item.quantidade)}</td>
            <td class="num" style="min-width:120px">
              <input type="text" inputmode="decimal" data-valor="${ui.esc(l.item.cotacao_item_id)}"
                     value="${l.disponivel ? String(l.valor).replace('.', ',') : ''}"
                     ${l.disponivel ? '' : 'disabled'} style="text-align:right">
            </td>
            <td><input type="checkbox" data-disponivel="${ui.esc(l.item.cotacao_item_id)}" ${l.disponivel ? 'checked' : ''}></td>
          </tr>`).join('')}
        </tbody>
      </table></div>
      ${res.naoEncontrados.length
        ? `<div class="aviso" style="margin-top:12px">Não reconheci ${res.naoEncontrados.length} linha(s): ${ui.esc(res.naoEncontrados.join(' · '))}</div>`
        : ''}
      <div class="linha-acoes" style="margin-top:12px">
        <button type="button" class="botao-primario" id="registrar">Registrar resposta</button>
      </div>`;

    for (const cb of corpo.querySelectorAll('[data-disponivel]')) {
      cb.addEventListener('change', () => {
        const input = corpo.querySelector(`[data-valor="${cb.dataset.disponivel}"]`);
        input.disabled = !cb.checked;
        if (cb.checked && !input.value) input.focus();
      });
    }

    corpo.querySelector('#registrar').addEventListener('click', async (ev) => {
      const enviar = [];
      let algumDisponivel = false;

      for (const l of res.linhas) {
        const id = l.item.cotacao_item_id;
        const marcado = corpo.querySelector(`[data-disponivel="${id}"]`).checked;
        const valor = paraNumero(corpo.querySelector(`[data-valor="${id}"]`).value);

        if (marcado) {
          if (valor === null || valor <= 0) {
            return ui.toast(`Informe o valor do item ${l.item.sku || l.item.descricao}.`, 'erro');
          }
          algumDisponivel = true;
        }

        enviar.push({
          cotacao_item_id: id,
          sku: l.item.sku,
          descricao: l.item.descricao,
          quantidade: Number(l.item.quantidade),
          unidade: l.item.unidade,
          valor_unitario: marcado ? valor : 0,
          disponivel: marcado,
        });
      }

      if (!algumDisponivel) {
        return ui.toast('Marque ao menos um item que o fornecedor atende.', 'erro');
      }

      const envio = pendentes.find((e) => e.fornecedor_id === fornecedorSelect.value);
      if (!envio) return ui.toast('Envio não encontrado para este fornecedor.', 'erro');

      ev.target.disabled = true;
      ev.target.textContent = 'Registrando…';

      try {
        const res = await rpc('fn_responder_cotacao', {
          p_token: envio.token,
          p_empresa: envio.fornecedores?.razao_social || 'Fornecedor',
          p_itens: enviar,
        });
        fechar();
        ui.toast(`Resposta registrada: ${res.itens} item(ns), total ${ui.brl(res.total)}.`);
        ctx.recarregar();
      } catch (erro) {
        ui.toast(erro.message, 'erro');
        ev.target.disabled = false;
        ev.target.textContent = 'Registrar resposta';
      }
    });
  });
}

function agruparRanking(ranking) {
  const mapa = new Map();
  const ordenado = [...ranking].sort((a, b) => (a.ordem - b.ordem) || (a.posicao - b.posicao));
  for (const r of ordenado) {
    if (!mapa.has(r.cotacao_item_id)) mapa.set(r.cotacao_item_id, []);
    mapa.get(r.cotacao_item_id).push(r);
  }
  return [...mapa.entries()].map(([itemId, ofertas]) => [
    { id: itemId, ...ofertas[0] },
    ofertas,
  ]);
}

function modalAprovacao(cot, ctx, agrupado, eans) {
  if (!agrupado.length) {
    ui.toast('Nenhuma oferta para aprovar.', 'erro');
    return;
  }

  const corpoHtml = agrupado.map(([item, ofertas]) => `
    <div class="cartao" style="box-shadow:none;margin-bottom:12px">
      <h3>${ui.esc(item.sku || '')} ${ui.esc(item.descricao)}</h3>
      <p class="sub">EAN ${ui.esc(eanDoMapa(eans, item.sku))} · ${ui.num(item.quantidade)} ${ui.esc(item.unidade)}</p>
      <table>
        <tbody>
          ${ofertas.map((o, idx) => `<tr>
            <td style="width:28px">
              <input type="radio" name="item-${ui.esc(item.id)}"
                     value="${ui.esc(o.fornecedor_id)}" ${idx === 0 ? 'checked' : ''}>
            </td>
            <td>${ui.esc(o.fornecedor || '—')}</td>
            <td class="num">${ui.brl(o.valor_unitario)}</td>
            <td class="num ${idx === 0 ? 'pos-1' : ''}">${idx === 0 ? 'menor custo' : ''}</td>
          </tr>`).join('')}
        </tbody>
      </table>
    </div>`).join('');

  const { fechar, corpo } = ui.modal({
    titulo: 'Aprovar vencedores',
    largura: '760px',
    corpo: `
      <p class="sub">O menor custo de cada item já vem marcado. Troque a seleção se quiser escolher outro fornecedor.</p>
      ${corpoHtml}
      <div class="linha-acoes">
        <button type="button" class="botao-primario" id="aprovar">Aprovar seleção</button>
        <button type="button" id="cancelar">Cancelar</button>
      </div>`,
  });

  corpo.querySelector('#cancelar').addEventListener('click', fechar);
  corpo.querySelector('#aprovar').addEventListener('click', async (ev) => {
    ev.target.disabled = true;
    ev.target.textContent = 'Aprovando…';

    const pares = [];
    let automatico = true;
    for (const [item, ofertas] of agrupado) {
      const marcado = corpo.querySelector(`input[name="item-${item.id}"]:checked`);
      if (!marcado) continue;
      pares.push({ cotacao_item_id: item.id, fornecedor_id: marcado.value });
      if (marcado.value !== ofertas[0].fornecedor_id) automatico = false;
    }

    try {
      const res = await rpc('fn_aprovar_cotacao', {
        p_cotacao_id: cot.id,
        p_itens: automatico ? null : pares,
      });
      fechar();
      const economia = Number(res.economia || 0);
      ui.toast(`Aprovação registrada: ${res.itens_aprovados} item(ns), total ${ui.brl(res.total)}`
        + (economia > 0 ? ` · economia de ${ui.brl(economia)}.` : '.'));
      ctx.recarregar();
    } catch (erro) {
      ui.toast(erro.message, 'erro');
      ev.target.disabled = false;
      ev.target.textContent = 'Aprovar seleção';
    }
  });
}

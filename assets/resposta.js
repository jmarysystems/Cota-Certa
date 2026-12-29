// Página pública de resposta do fornecedor (acesso por token, sem login).
import { rpc } from './api.js';
import * as ui from './ui.js';

const app = document.getElementById('app');

function tela(mensagem, tipo = 'erro') {
  app.innerHTML = `
    <div class="tela-login">
      <div class="cartao-login" style="max-width:520px">
        <div class="marca"><span class="marca-icone">◫</span>Cotação</div>
        <h1>${tipo === 'erro' ? 'Não foi possível abrir' : 'Tudo certo'}</h1>
        <p class="sub">${ui.esc(mensagem)}</p>
      </div>
    </div>`;
}

function numeroDoCampo(v) {
  const n = Number(String(v ?? '').replace(/\./g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : 0;
}

// Rascunho local por link da cotação: no celular, trocar de aplicativo pode
// recarregar a página; o preenchimento volta do aparelho, sem enviar nada.
function lerRascunho(chave) {
  try {
    const texto = localStorage.getItem(chave);
    return texto ? JSON.parse(texto) : null;
  } catch (_) {
    return null;
  }
}

function gravarRascunho(chave, rascunho) {
  try {
    localStorage.setItem(chave, JSON.stringify(rascunho));
    return true;
  } catch (_) {
    return false;
  }
}

function apagarRascunho(chave) {
  try { localStorage.removeItem(chave); } catch (_) { /* sem armazenamento */ }
}

async function iniciar() {
  const token = new URLSearchParams(location.search).get('token');
  if (!token) return tela('Link sem token. Peça um novo link ao comprador.');
  const chaveRascunho = `cota-certa-rascunho:${token}`;

  let dados;
  try {
    dados = await rpc('fn_cotacao_publica', { p_token: token });
  } catch (erro) {
    return tela(erro.message);
  }

  const { cotacao, fornecedor, itens, ja_respondido } = dados;

  // Colunas de apoio: estoque atual, venda média/dia, Curva A e último
  // custo deste fornecedor. Se a função ainda não existir no banco, a tela
  // abre do mesmo jeito, com "—" nessas colunas.
  let colunas = null;
  try {
    colunas = await rpc('fn_cotacao_publica_colunas', { p_token: token });
  } catch (_) {
    colunas = null;
  }
  const extraPorItem = new Map(
    (colunas?.itens || []).map((c) => [String(c.cotacao_item_id), c]));
  const periodoVenda = colunas?.periodo_venda;
  const notaPeriodo = periodoVenda
    ? ` Venda média/dia = média diária de ${ui.dataBR(periodoVenda.inicio)} a ${ui.dataBR(periodoVenda.fim)} na loja.`
    : '';

  if (ja_respondido) {
    apagarRascunho(chaveRascunho);
    return tela(`A cotação ${cotacao.codigo} já foi respondida por ${fornecedor?.nome || 'este fornecedor'}. Obrigado!`, 'ok');
  }

  if (cotacao.prazo_encerrado) {
    apagarRascunho(chaveRascunho);
    return tela(`O prazo para responder a cotação ${cotacao.codigo} encerrou em ${ui.dataHoraBR(cotacao.prazo_resposta)}.`, 'ok');
  }

  app.innerHTML = `
    <div class="tela-login" style="display:block;padding:32px 16px">
      <div style="max-width:1320px;margin:0 auto">
        <div class="cartao">
          <div class="marca"><span class="marca-icone">◫</span>Cotação</div>
          <h1>${ui.esc(cotacao.titulo || 'Pedido de cotação')}</h1>
          <p class="sub">
            <span class="mono">${ui.esc(cotacao.codigo)}</span> ·
            Para <strong>${ui.esc(fornecedor?.nome || '')}</strong>
            ${cotacao.prazo_resposta ? ` · responda até ${ui.dataHoraBR(cotacao.prazo_resposta)}` : ''}
          </p>
          ${cotacao.observacao ? `<p>${ui.esc(cotacao.observacao)}</p>` : ''}
        </div>

        <form id="form-resposta">
          <div class="cartao">
            <h2>Itens para cotar</h2>
            <p class="sub">Preencha o valor unitário de cada item e, se quiser, a quantidade sugerida. Desmarque o que não puder fornecer.${ui.esc(notaPeriodo)}</p>
            <p class="sub" id="rascunho-status" aria-live="polite">O preenchimento é salvo automaticamente neste aparelho. Se sair e voltar para esta página, os valores digitados continuam aqui.</p>
            <div class="tabela-rolagem">
              <table>
                <thead>
                  <tr>
                    <th>Fornecer</th><th>SKU</th><th>Descrição</th>
                    <th class="num">Estoque atual</th><th class="num">Venda média/dia</th>
                    <th>Curva A</th><th class="num">Último custo deste fornecedor</th>
                    <th class="num">Qtd.</th><th>Un.</th><th class="num">Valor unit. (R$)</th><th class="num">Quantidade sugerida</th><th class="num">Subtotal</th>
                  </tr>
                </thead>
                <tbody>
                  ${itens.map((i, idx) => {
                    const c = extraPorItem.get(String(i.cotacao_item_id)) || {};
                    const detalheCusto = c.ultimo_custo_fornecedor == null ? ''
                      : `<div class="sub">${ui.dataBR(c.ultimo_custo_data)}${c.ultimo_custo_mesma_loja === false ? ' · outra loja' : ''}</div>`;
                    return `
                    <tr data-linha="${idx}">
                      <td><input type="checkbox" class="disponivel" checked data-index="${idx}"></td>
                      <td class="mono">${ui.esc(i.sku || '—')}</td>
                      <td>${ui.esc(i.descricao)}</td>
                      <td class="num">${ui.num(c.estoque_atual)}</td>
                      <td class="num">${ui.num(c.venda_media_dia)}</td>
                      <td>${c.curva_a == null ? '—' : (c.curva_a ? 'Sim' : 'Não')}</td>
                      <td class="num">${ui.brl(c.ultimo_custo_fornecedor)}${detalheCusto}</td>
                      <td class="num">${ui.num(i.quantidade)}</td>
                      <td>${ui.esc(i.unidade)}</td>
                      <td class="num" style="min-width:130px">
                        <input type="text" inputmode="decimal" class="valor" data-index="${idx}"
                               data-qtd="${ui.esc(i.quantidade)}" placeholder="0,00">
                      </td>
                      <td class="num" style="min-width:150px">
                        <input type="text" inputmode="decimal" class="qtd-sugerida" data-index="${idx}"
                               placeholder="Opcional" aria-label="Quantidade sugerida de ${ui.esc(i.descricao)}">
                      </td>
                      <td class="num subtotal" data-index="${idx}">—</td>
                    </tr>`;
                  }).join('')}
                </tbody>
                <tfoot>
                  <tr><th colspan="11">Total</th><th class="num" id="total">R$ 0,00</th></tr>
                </tfoot>
              </table>
            </div>
          </div>

          <div class="cartao">
            <h2>Condições</h2>
            <div class="grade grade-3">
              ${ui.campoTexto('Prazo de entrega', 'prazo_entrega', '', { placeholder: '5 dias úteis' })}
              ${ui.campoTexto('Condição de pagamento', 'pagamento', '', { placeholder: '30 dias / boleto' })}
              ${ui.campoTexto('Validade da proposta', 'validade', '', { placeholder: '15 dias' })}
            </div>
            ${ui.campoArea('Observações', 'observacao')}
            <div class="linha-acoes">
              <button type="submit" class="botao-primario" id="enviar">Enviar proposta</button>
            </div>
            <p class="sub" style="margin-top:10px">Ao enviar, não será possível editar a resposta.</p>
          </div>
        </form>
      </div>
    </div>`;

  const form = document.getElementById('form-resposta');

  function recalcular() {
    let total = 0;
    for (const input of form.querySelectorAll('.valor')) {
      const idx = input.dataset.index;
      const linha = form.querySelector(`[data-linha="${idx}"]`);
      const disponivel = linha.querySelector('.disponivel').checked;
      const qtd = Number(input.dataset.qtd) || 0;
      const valor = numeroDoCampo(input.value);
      const subtotal = disponivel ? qtd * valor : 0;
      const alvo = form.querySelector(`.subtotal[data-index="${idx}"]`);
      alvo.textContent = disponivel && valor ? ui.brl(subtotal) : '—';
      total += subtotal;
    }
    document.getElementById('total').textContent = ui.brl(total);
  }

  const statusRascunho = document.getElementById('rascunho-status');
  let rascunhoAtivo = false;
  let temporizadorRascunho = null;

  function horaRascunho(quando) {
    return new Date(quando).toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  }

  function salvarRascunho() {
    if (!rascunhoAtivo) return;
    const salvoEm = Date.now();
    const itensRascunho = {};
    for (const input of form.querySelectorAll('.valor')) {
      const idx = Number(input.dataset.index);
      const linha = form.querySelector(`[data-linha="${idx}"]`);
      itensRascunho[String(itens[idx].cotacao_item_id)] = {
        disponivel: linha.querySelector('.disponivel').checked,
        valor: input.value,
        quantidade_sugerida: linha.querySelector('.qtd-sugerida').value,
      };
    }
    const gravou = gravarRascunho(chaveRascunho, {
      versao: 1,
      salvo_em: salvoEm,
      itens: itensRascunho,
      condicoes: {
        prazo_entrega: form.prazo_entrega.value,
        pagamento: form.pagamento.value,
        validade: form.validade.value,
        observacao: form.observacao.value,
      },
      rolagem: window.scrollY,
    });
    statusRascunho.textContent = gravou
      ? `Rascunho salvo automaticamente neste aparelho às ${horaRascunho(salvoEm)}. Pode sair e voltar que os valores continuam aqui.`
      : 'Não foi possível salvar o rascunho neste aparelho. Mantenha esta página aberta até enviar.';
  }

  function agendarRascunho() {
    rascunhoAtivo = true;
    clearTimeout(temporizadorRascunho);
    temporizadorRascunho = setTimeout(salvarRascunho, 250);
  }

  function restaurarRascunho() {
    const rascunho = lerRascunho(chaveRascunho);
    if (!rascunho || rascunho.versao !== 1 || !rascunho.itens) return;
    let recuperados = 0;
    for (const input of form.querySelectorAll('.valor')) {
      const idx = Number(input.dataset.index);
      const salvo = rascunho.itens[String(itens[idx].cotacao_item_id)];
      if (!salvo) continue;
      const linha = form.querySelector(`[data-linha="${idx}"]`);
      linha.querySelector('.disponivel').checked = salvo.disponivel !== false;
      input.value = salvo.valor || '';
      linha.querySelector('.qtd-sugerida').value = salvo.quantidade_sugerida || '';
      if (salvo.valor || salvo.quantidade_sugerida || salvo.disponivel === false) recuperados += 1;
    }
    const condicoes = rascunho.condicoes || {};
    form.prazo_entrega.value = condicoes.prazo_entrega || '';
    form.pagamento.value = condicoes.pagamento || '';
    form.validade.value = condicoes.validade || '';
    form.observacao.value = condicoes.observacao || '';
    rascunhoAtivo = true;
    statusRascunho.textContent = recuperados
      ? `Rascunho recuperado: ${recuperados} item(ns) já preenchido(s), salvo às ${horaRascunho(rascunho.salvo_em || Date.now())}. Continue de onde parou.`
      : 'Rascunho recuperado neste aparelho. Continue de onde parou.';
    if (Number(rascunho.rolagem) > 0) {
      requestAnimationFrame(() => window.scrollTo(0, Number(rascunho.rolagem)));
    }
  }

  restaurarRascunho();

  form.addEventListener('input', () => { recalcular(); agendarRascunho(); });
  form.addEventListener('change', () => { recalcular(); agendarRascunho(); });
  // No celular a página pode ser descartada ao trocar de aplicativo:
  // grava na hora ao ocultar/fechar, sem esperar o temporizador.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') salvarRascunho();
  });
  window.addEventListener('pagehide', salvarRascunho);
  window.addEventListener('beforeunload', salvarRascunho);
  window.addEventListener('scroll', () => { if (rascunhoAtivo) agendarRascunho(); }, { passive: true });

  form.addEventListener('submit', async (ev) => {
    ev.preventDefault();
    const botao = document.getElementById('enviar');
    const lista = [];

    for (const input of form.querySelectorAll('.valor')) {
      const idx = input.dataset.index;
      const linha = form.querySelector(`[data-linha="${idx}"]`);
      const disponivel = linha.querySelector('.disponivel').checked;
      const item = itens[Number(idx)];
      const valor = numeroDoCampo(input.value);

      if (disponivel && !(valor > 0)) {
        input.focus();
        return ui.toast(`Informe o valor do item "${item.descricao}".`, 'erro');
      }

      const campoSugerida = linha.querySelector('.qtd-sugerida');
      const textoSugerida = campoSugerida.value.trim();
      const quantidadeSugerida = textoSugerida ? numeroDoCampo(textoSugerida) : null;
      if (disponivel && textoSugerida && !(quantidadeSugerida > 0)) {
        campoSugerida.focus();
        return ui.toast(`Informe uma quantidade sugerida válida para o item "${item.descricao}", ou deixe o campo em branco.`, 'erro');
      }

      lista.push({
        cotacao_item_id: item.cotacao_item_id,
        sku: item.sku,
        descricao: item.descricao,
        quantidade: Number(item.quantidade),
        unidade: item.unidade,
        valor_unitario: valor,
        quantidade_sugerida: disponivel ? quantidadeSugerida : null,
        disponivel,
      });
    }

    if (!lista.some((i) => i.disponivel)) {
      return ui.toast('Marque ao menos um item que você pode fornecer.', 'erro');
    }

    botao.disabled = true;
    botao.textContent = 'Enviando…';

    try {
      const res = await rpc('fn_responder_cotacao', {
        p_token: token,
        p_empresa: fornecedor?.nome || '',
        p_itens: lista,
        p_prazo_entrega: form.prazo_entrega.value || null,
        p_pagamento: form.pagamento.value || null,
        p_validade: form.validade.value || null,
        p_observacao: form.observacao.value || null,
      });
      apagarRascunho(chaveRascunho);
      tela(`Proposta enviada com sucesso. Total: ${ui.brl(res.total)}.`, 'ok');
    } catch (erro) {
      ui.toast(erro.message, 'erro');
      botao.disabled = false;
      botao.textContent = 'Enviar proposta';
    }
  });

  recalcular();
}

iniciar();

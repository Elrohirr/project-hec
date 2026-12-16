/**
 * checker.js — Lógica da tela "Contra-checker" (checker.html).
 *
 * Fluxo:
 *   1. Usuário seleciona o PDF do contracheque (somente .pdf, limite 5 MB).
 *   2. btnAnalyze chama handleAnalyze():
 *      - Envia o PDF para POST /api/v1/pdf/paycheck (Api.previewPaycheck).
 *      - Renderiza o card "Dados extraídos" com renderExtraction().
 *      - Envia o objeto íntegro para POST /api/v1/pdf/compare (Api.comparePaycheck).
 *      - Renderiza o card "Comparação com o HourFlow" com renderComparison().
 *   3. Falhas são tratadas de forma isolada por card.
 *   4. btnReset chama resetPage(): limpa input, cards, mensagens e memória.
 *
 * Segurança:
 *   - O contracheque fica apenas em variável em memória (currentPaycheck).
 *   - Nunca gravado em localStorage/sessionStorage nem no console.
 *   - Dados externos são inseridos no DOM via textContent / createElement.
 */

// Limite de tamanho do arquivo (mesmo do multer no backend)
const MAX_FILE_SIZE = 5000000; // 5 MB

// Ordem de exibição nas duas tabelas (cópia ordenada; o original nunca é alterado)
const DISPLAY_ORDER = ['0336', '0338', '0339', '0141', '3120', '3049'];

// Rubrica ocultada apenas na tela (permanece no objeto enviado ao compare)
const HIDDEN_RUBRIC = '6014';

// Estado em memória (dados financeiros: sem storage, sem console)
let currentPaycheck = null;
let selectedFile = null;
let isAnalyzing = false;

// ---------------------------------------------------------------------------
// Referências aos elementos do DOM
// ---------------------------------------------------------------------------
const els = {
  paycheckFile: document.getElementById('paycheckFile'),
  btnAnalyze: document.getElementById('btnAnalyze'),
  btnReset: document.getElementById('btnReset'),
  btnRetryCompare: document.getElementById('btnRetryCompare'),
  statusMessage: document.getElementById('statusMessage'),

  checkerDropzone: document.getElementById('checker-dropzone'),
  checkerBrowseButton: document.getElementById('checker-browse-button'),
  checkerFileName: document.getElementById('checker-file-name'),

  extractPanel: document.getElementById('extractPanel'),
  extractMeta: document.getElementById('extractMeta'),
  extractLoading: document.getElementById('extractLoading'),
  extractError: document.getElementById('extract-error'),
  extractTableBody: document.getElementById('extractTableBody'),
  extractEmptyState: document.getElementById('extract-empty-state'),

  comparePanel: document.getElementById('comparePanel'),
  compareSummary: document.getElementById('compareSummary'),
  compareLoading: document.getElementById('compareLoading'),
  compareError: document.getElementById('compare-error'),
  compareRetry: document.getElementById('compare-retry'),
  compareTableBody: document.getElementById('compareTableBody'),
  compareEmptyState: document.getElementById('compare-empty-state'),
};

// Cards de tabela (para mostrar/ocultar a tabela junto com os estados)
const extractTableCard = els.extractPanel?.querySelector('.table-card');
const compareTableCard = els.comparePanel?.querySelector('.table-card');

// ---------------------------------------------------------------------------
// Utilitários
// ---------------------------------------------------------------------------

/**
 * Verifica se o modo privacidade está ativo.
 * Reusa o mesmo mecanismo do projeto (window.Privacy / data-privacy).
 */
function isPrivacyEnabled() {
  if (typeof window.Privacy !== 'undefined' && typeof window.Privacy.isEnabled === 'function') {
    return window.Privacy.isEnabled();
  }
  return document.documentElement.hasAttribute('data-privacy');
}

/**
 * Formata um número como moeda brasileira (R$ 1.234,56).
 * null / undefined / NaN → "—". Modo privacidade → "***".
 */
function formatBRL(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  if (isPrivacyEnabled()) return '***';
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(Number(n));
}

/**
 * Formata um número de horas com 2 casas decimais em pt-BR.
 * null / undefined / NaN → "—".
 */
function formatHours(n) {
  if (n == null || Number.isNaN(Number(n))) return '—';
  return Number(n).toLocaleString('pt-BR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

/**
 * Converte uma string monetária no formato BR ("1.378,01") para número.
 * Se já for número, retorna como está. Retorna NaN quando não for possível converter.
 */
function parseBrCurrency(s) {
  if (s == null) return NaN;
  if (typeof s === 'number') return s;
  return Number(String(s).replace(/\./g, '').replace(',', '.'));
}


// ---------------------------------------------------------------------------
// Helpers de mensagem, selos e notas de diferença
// ---------------------------------------------------------------------------

/**
 * Mostra/esconde a mensagem de status global (statusMessage).
 */
function setStatusMessage(message, isError = true) {
  if (!els.statusMessage) return;
  els.statusMessage.textContent = message || '';
  els.statusMessage.hidden = !message;
  if (message) {
    els.statusMessage.classList.remove('success-box', 'error-box');
    els.statusMessage.classList.add(isError ? 'error-box' : 'success-box');
  }
}

function clearStatusMessage() {
  setStatusMessage('');
}

/**
 * Cria um selo de situação (Confere / Diverge) com texto e ícone.
 * Reutiliza as classes de selo existentes no CSS (checker-ok / checker-diverge).
 */
function makeStatusBadge(isOk) {
  const badge = document.createElement('span');
  badge.className = 'badge ' + (isOk ? 'checker-ok' : 'checker-diverge');
  const icon = document.createElement('span');
  icon.className = 'badge-icon';
  icon.setAttribute('aria-hidden', 'true');
  icon.textContent = isOk ? '✓' : '✗';
  const label = document.createElement('span');
  label.textContent = isOk ? 'Confere' : 'Diverge';
  badge.appendChild(icon);
  badge.appendChild(label);
  return badge;
}

/**
 * Cria uma nota de diferença (diff-note) quando o backend envia hoursDiff / valuesDiff.
 */
function makeDiffNote(text) {
  const note = document.createElement('span');
  note.className = 'diff-note';
  note.textContent = text;
  return note;
}

// ---------------------------------------------------------------------------
// Estado dos cards (loading / erro / sucesso / vazio)
// ---------------------------------------------------------------------------

function hideExtractStates() {
  els.extractLoading.hidden = true;
  els.extractError.hidden = true;
  els.extractEmptyState.hidden = true;
  if (extractTableCard) extractTableCard.hidden = true;
}

function hideCompareStates() {
  els.compareLoading.hidden = true;
  els.compareError.hidden = true;
  els.compareRetry.hidden = true;
  els.compareEmptyState.hidden = true;
  if (compareTableCard) compareTableCard.hidden = true;
}

function setExtractLoadingState() {
  hideExtractStates();
  els.extractPanel.hidden = false;
  els.extractLoading.hidden = false;
  els.extractMeta.textContent = '';
}

function setCompareLoadingState() {
  hideCompareStates();
  els.comparePanel.hidden = false;
  els.compareLoading.hidden = false;
  els.compareSummary.textContent = '';
}

function showExtractionError(message) {
  hideExtractStates();
  els.extractPanel.hidden = false;
  els.extractError.textContent = message;
  els.extractError.hidden = false;
}

function showCompareError(message) {
  hideCompareStates();
  els.comparePanel.hidden = false;
  els.compareError.textContent = message;
  els.compareError.hidden = false;
  els.compareRetry.hidden = false;
}

function showCompareEmpty() {
  hideCompareStates();
  els.comparePanel.hidden = false;
  els.compareEmptyState.hidden = false;
  if (compareTableCard) compareTableCard.hidden = true;
}

// ---------------------------------------------------------------------------
// Chamadas à API (mesmo padrão de import.js / api.js)
// ---------------------------------------------------------------------------

/**
 * Envia o PDF do contracheque para extração.
 * POST /api/v1/pdf/paycheck — multipart, campo "file".
 */
function fetchPaycheckPreview(file) {
  return Api.previewPaycheck(file);
}

/**
 * Envia o objeto do contracheque para comparação.
 * POST /api/v1/pdf/compare — JSON { paycheck }.
 */
function fetchPaycheckCompare(paycheck) {
  return Api.comparePaycheck(paycheck);
}

// ---------------------------------------------------------------------------
// Renderização
// ---------------------------------------------------------------------------

/**
 * Ordena uma cópia do array para exibição.
 * Ordem preferencial: 0336, 0338, 0339, 0141, 3120, 3049.
 * Rubricas fora da lista vão ao final, na ordem recebida.
 * Nunca muta o array original.
 */
function orderForDisplay(items) {
  return [...items].sort((a, b) => {
    const ai = DISPLAY_ORDER.indexOf(a['Rúbrica'] ?? a.rubric);
    const bi = DISPLAY_ORDER.indexOf(b['Rúbrica'] ?? b.rubric);
    if (ai === -1 && bi === -1) return 0;
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });
}

/**
 * Renderiza o card "Dados extraídos".
 */
function renderExtraction(paycheck) {
  if (!paycheck) {
    showExtractionError('Não foi possível extrair os dados do contracheque.');
    return;
  }

  hideExtractStates();
  els.extractPanel.hidden = false;

  // --- Meta: mês de referência e salário hora ---
  els.extractMeta.textContent = '';

  const monthLabel = document.createElement('span');
  monthLabel.className = 'meta-label';
  monthLabel.textContent = 'Mês de referência';
  const monthValue = document.createElement('span');
  monthValue.className = 'meta-value';
  monthValue.textContent = paycheck.monthRef || '—';

  const wageLabel = document.createElement('span');
  wageLabel.className = 'meta-label';
  wageLabel.textContent = 'Salário hora';
  const wageValue = document.createElement('span');
  wageValue.className = 'meta-value';
  wageValue.textContent = formatBRL(paycheck.wageRef);

  els.extractMeta.appendChild(monthLabel);
  els.extractMeta.appendChild(monthValue);
  els.extractMeta.appendChild(wageLabel);
  els.extractMeta.appendChild(wageValue);

  // --- Tabela de rubricas ---
  const finalDoc = paycheck.finalDoc;
  els.extractTableBody.textContent = '';

  if (!Array.isArray(finalDoc) || finalDoc.length === 0) {
    els.extractEmptyState.hidden = false;
    els.extractSuccess.hidden = false;
    return;
  }

  // Ordena uma cópia e filtra a 6014 APENAS na exibição
  const ordered = orderForDisplay(finalDoc);
  const displayRows = ordered.filter((row) => row['Rúbrica'] !== HIDDEN_RUBRIC);

  if (displayRows.length === 0) {
    els.extractEmptyState.hidden = false;
    els.extractSuccess.hidden = false;
    return;
  }

  if (extractTableCard) extractTableCard.hidden = false;
  els.extractEmptyState.hidden = true;

  displayRows.forEach((row) => {
    const tr = document.createElement('tr');

    const tdRubric = document.createElement('td');
    tdRubric.textContent = row['Rúbrica'];

    const tdDesc = document.createElement('td');
    tdDesc.textContent = row['Descrição'] || '—';

    const tdUnit = document.createElement('td');
    tdUnit.className = 'numeric';
    tdUnit.textContent =
      row['Unidade'] !== undefined && row['Unidade'] !== null ? String(row['Unidade']) : '—';

    const tdValue = document.createElement('td');
    tdValue.className = 'numeric';
    tdValue.textContent = formatBRL(parseBrCurrency(row['Valor']));

    tr.appendChild(tdRubric);
    tr.appendChild(tdDesc);
    tr.appendChild(tdUnit);
    tr.appendChild(tdValue);
    els.extractTableBody.appendChild(tr);
  });

  els.extractSuccess.hidden = false;
}

/**
 * Renderiza o card "Comparação com o HourFlow".
 * @param {Array} rows - array de linhas de comparação da API.
 */
function renderComparison(rows) {
  hideCompareStates();
  els.comparePanel.hidden = false;

  const displayRows = Array.isArray(rows) ? rows.filter((r) => r.rubric !== HIDDEN_RUBRIC) : [];

  // Conta rubricas que conferem (nenhum status presente é false)
  let matching = 0;
  displayRows.forEach((row) => {
    const statuses = [];
    if (row.hoursStatus !== undefined) statuses.push(row.hoursStatus);
    if (row.valueStatus !== undefined) statuses.push(row.valueStatus);
    if (statuses.length > 0 && statuses.every((s) => s === true)) {
      matching++;
    }
  });

  els.compareSummary.textContent = `${matching} de ${displayRows.length} rubrica(s) conferem`;

  els.compareTableBody.textContent = '';

  if (displayRows.length === 0) {
    els.compareEmptyState.hidden = false;
    return;
  }

  if (compareTableCard) compareTableCard.hidden = false;
  els.compareEmptyState.hidden = true;

  displayRows.forEach((row) => {
    const tr = document.createElement('tr');

    // Rubrica
    const tdRubric = document.createElement('td');
    tdRubric.textContent = row.rubric;
    tr.appendChild(tdRubric);

    // Descrição
    const tdLabel = document.createElement('td');
    tdLabel.textContent = row.label || '—';
    tr.appendChild(tdLabel);

    // Horas (contracheque)
    const tdPayHours = document.createElement('td');
    tdPayHours.className = 'numeric';
    tdPayHours.textContent = formatHours(row.paycheckHours);
    tr.appendChild(tdPayHours);

    // Horas (HourFlow)
    const tdHours = document.createElement('td');
    tdHours.className = 'numeric';
    if (row.hours === undefined || row.hours === null) {
      // Ex.: rúbrica 3049 não tem horas
      tdHours.textContent = '—';
    } else {
      tdHours.textContent = formatHours(row.hours);
    }
    tr.appendChild(tdHours);

    // Situação horas
    const tdHoursStatus = document.createElement('td');
    tdHoursStatus.className = 'status-cell';
    if (row.hoursStatus === undefined || row.hours === undefined || row.hours === null) {
      // Sem selo de horas (ex.: 3049)
      tdHoursStatus.textContent = '—';
    } else {
      tdHoursStatus.appendChild(makeStatusBadge(row.hoursStatus === true));
      if (row.hoursDiff != null) {
        tdHoursStatus.appendChild(makeDiffNote(`Diferença: ${formatHours(row.hoursDiff)}`));
      }
    }
    tr.appendChild(tdHoursStatus);

    // Valor (contracheque)
    const tdPayValue = document.createElement('td');
    tdPayValue.className = 'numeric';
    tdPayValue.textContent = formatBRL(row.paycheckValue != null ? row.paycheckValue : NaN);
    tr.appendChild(tdPayValue);

    // Valor (HourFlow)
    const tdValue = document.createElement('td');
    tdValue.className = 'numeric';
    tdValue.textContent = formatBRL(row.value != null ? row.value : NaN);
    tr.appendChild(tdValue);

    // Situação valor
    const tdValueStatus = document.createElement('td');
    tdValueStatus.className = 'status-cell';
    if (row.valueStatus === undefined) {
      tdValueStatus.textContent = '—';
    } else {
      tdValueStatus.appendChild(makeStatusBadge(row.valueStatus === true));
      const diffKey = row.valueDiff != null ? 'valueDiff' : row.valuesDiff != null ? 'valuesDiff' : null;
      if (diffKey) {
        tdValueStatus.appendChild(makeDiffNote(`Diferença: ${formatBRL(row[diffKey])}`));
      }
    }
    tr.appendChild(tdValueStatus);

    els.compareTableBody.appendChild(tr);
  });
}

// ---------------------------------------------------------------------------
// Fluxo principal
// ---------------------------------------------------------------------------

/**
 * Inicia a análise do contracheque: extração e comparação.
 */
async function handleAnalyze() {
  const fileInput = els.paycheckFile;
  const file = fileInput.files && fileInput.files[0];

  // Validação antes de enviar
  if (!file) {
    setStatusMessage('Selecione um arquivo PDF antes de analisar.', true);
    return;
  }
  if (!/\.pdf$/i.test(file.name || '')) {
    setStatusMessage('Selecione um arquivo PDF válido (extensão .pdf).', true);
    return;
  }
  if (file.size > MAX_FILE_SIZE) {
    setStatusMessage('O arquivo é muito grande. Limite: 5 MB.', true);
    return;
  }

  isAnalyzing = true;
  els.btnAnalyze.disabled = true;
  clearStatusMessage();

  // Coloca ambos os cards em carregando
  setExtractLoadingState();
  setCompareLoadingState();
  currentPaycheck = null;

  try {
    // 1. Extração
    const paycheck = await fetchPaycheckPreview(file);
    currentPaycheck = paycheck;
    renderExtraction(paycheck);

    // 2. Comparação (usa o objeto íntegro, sem alterações)
    try {
      const rows = await fetchPaycheckCompare(paycheck);
      renderComparison(rows);
    } catch (compareErr) {
      // Só a comparação falhou: extração permanece, comparação mostra erro + retry
      showCompareError((compareErr && compareErr.message) || 'Não foi possível comparar com o HourFlow.');
    }
  } catch (previewErr) {
    // Extração falhou: erro no card de extração e comparação vazia
    showExtractionError((previewErr && previewErr.message) || 'Não foi possível extrair os dados do PDF.');
    showCompareEmpty();
  } finally {
    isAnalyzing = false;
    els.btnAnalyze.disabled = false;
  }
}

/**
 * Limpa a página: input, cards, mensagens e objeto em memória.
 */
function resetPage() {
  if (els.paycheckFile) els.paycheckFile.value = '';
  currentPaycheck = null;
  isAnalyzing = false;
  els.btnAnalyze.disabled = true;
  clearStatusMessage();

  hideExtractStates();
  els.extractPanel.hidden = true;
  els.extractMeta.textContent = '';

  hideCompareStates();
  els.comparePanel.hidden = true;
  els.compareSummary.textContent = '';
}

// ---------------------------------------------------------------------------
// Eventos
// ---------------------------------------------------------------------------

document.addEventListener('DOMContentLoaded', () => {
  // Abre o seletor de arquivo ao clicar no botão ou na dropzone
  els.checkerBrowseButton?.addEventListener('click', (event) => {
    event.stopPropagation();
    els.paycheckFile.click();
  });

  els.checkerDropzone?.addEventListener('click', () => {
    els.paycheckFile.click();
  });

  els.checkerDropzone?.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      els.paycheckFile.click();
    }
  });

  // Atualiza o nome do arquivo exibido e habilita/desabilita o botão de análise
  els.paycheckFile?.addEventListener('change', () => {
    const hasFile = els.paycheckFile.files && els.paycheckFile.files[0];
    els.checkerFileName.textContent = hasFile ? hasFile.name : '';
    els.btnAnalyze.disabled = !hasFile || isAnalyzing;
    clearStatusMessage();
    // Esconde cards ao selecionar um novo arquivo
    if (hasFile) {
      els.extractPanel.hidden = true;
      els.comparePanel.hidden = true;
    }
  });

  // Drag & drop na dropzone
  ['dragenter', 'dragover'].forEach((evt) => {
    els.checkerDropzone?.addEventListener(evt, (event) => {
      event.preventDefault();
      els.checkerDropzone.classList.add('dragover');
    });
  });

  ['dragleave', 'drop'].forEach((evt) => {
    els.checkerDropzone?.addEventListener(evt, (event) => {
      event.preventDefault();
      els.checkerDropzone.classList.remove('dragover');
    });
  });

  els.checkerDropzone?.addEventListener('drop', (event) => {
    const file = event.dataTransfer && event.dataTransfer.files && event.dataTransfer.files[0];
    if (file) {
      els.paycheckFile.files = event.dataTransfer.files;
      // Dispara o evento change manualmente para atualizar a UI
      const changeEvent = new Event('change', { bubbles: true });
      els.paycheckFile.dispatchEvent(changeEvent);
    }
  });

  els.btnAnalyze?.addEventListener('click', handleAnalyze);
  els.btnReset?.addEventListener('click', resetPage);

  // Botão "Tentar comparar novamente" reusa o objeto em memória
  els.btnRetryCompare?.addEventListener('click', () => {
    if (!currentPaycheck) return;
    setCompareLoadingState();
    fetchPaycheckCompare(currentPaycheck)
      .then((rows) => renderComparison(rows))
      .catch((err) => {
        showCompareError((err && err.message) || 'Não foi possível comparar com o HourFlow.');
      });
  });
});


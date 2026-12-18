/**
 * Página de administração: gestão das configurações de vale-refeição.
 * Usa GET /api/v1/admin (listar), POST /api/v1/admin (criar)
 * e PATCH /api/v1/admin/:id (atualizar vigência).
 * A seção de usuários usa GET /api/v1/admin/users.
 */
document.addEventListener('DOMContentLoaded', () => {
  const form = document.getElementById('admin-create-form');
  const codeSelect = document.getElementById('config-code');
  const unitValueInput = document.getElementById('config-unit-value');
  const effectiveFromInput = document.getElementById('config-effective-from');
  const createSubmit = document.getElementById('create-submit-button');
  const createErrorBox = document.getElementById('create-error-box');
  const createSuccessBox = document.getElementById('create-success-box');

  const tableBody = document.getElementById('config-table-body');
  const emptyState = document.getElementById('empty-state');

  const usersTableBody = document.getElementById('users-table-body');
  const usersEmptyState = document.getElementById('users-empty-state');

  // Data+hora para o último login dos usuários. A vigência usa o dateFormatter
  // global de format.js (somente data, UTC, dd/mm/aaaa).
  const dateTimeFormatter = new Intl.DateTimeFormat('pt-BR', {
    dateStyle: 'short',
    timeStyle: 'short'
  });

  let configs = []; // todas as configurações vindas do backend (GET /admin)

  // ---- Helpers -----------------------------------------------------------------
  function escapeHtml(text) {
    const div = document.createElement('div');
    div.textContent = text ?? '';
    return div.innerHTML;
  }

  // Data de hoje como YYYY-MM-DD em UTC.
  function todayISOUTC() {
    const today = new Date();
    return today.toISOString().split('T')[0];
  }

  // Converte qualquer string de data (ISO com fuso ou YYYY-MM-DD) para YYYY-MM-DD em UTC,
  // adequado para <input type="date">. Retorna string vazia quando a data é inválida/ausente.
  function toDateInputValue(isoString) {
    if (!isoString) return '';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return '';
    return d.toISOString().split('T')[0];
  }

  // Formata data ISO UTC (meia-noite) para dd/mm/YYYY sem deslocamento de fuso.
  // Usa o dateFormatter global de format.js (pt-BR, timeZone UTC). Retorna '—' quando inválida.
  function formatConfigDate(isoString) {
    if (!isoString) return '—';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return '—';
    return dateFormatter.format(d);
  }

  function setLoading(isLoading) {
    createSubmit.disabled = isLoading;
    createSubmit.textContent = isLoading ? 'Criando…' : 'Criar configuração';
  }

  function setMessages({ error = '', success = '' } = {}) {
    createErrorBox.textContent = error;
    createErrorBox.hidden = !error;
    createSuccessBox.textContent = success;
    createSuccessBox.hidden = !success;
  }

  // Monta a mensagem com o quantitativo de vales-refeição recalculados (create/update)
  function formatMealVoucherRevalueMessage(result) {
    const qtde = result.updatedMealVoucher ?? result.mealvouchersQtde ?? 0;
    let msg = '';
    if (qtde > 0) {
      msg += ' Recalculados: ' + qtde + ' vale(s)-refeição.';
    }
    return msg;
  }

  // ---- Carregar e renderizar configurações --------------------------------------
  async function loadConfigs() {
    try {
      const data = await Api.getMealVoucherConfigs();
      configs = Array.isArray(data) ? data : [];
      // Ordena por código e, dentro de cada código, por vigência decrescente (mais recente primeiro).
      // Datas inválidas/ausentes ficam por último.
      configs.sort((a, b) => {
        if (a.code < b.code) return -1;
        if (a.code > b.code) return 1;
        const effA = new Date(a.effectiveFrom).getTime();
        const effB = new Date(b.effectiveFrom).getTime();
        if (Number.isNaN(effA) && Number.isNaN(effB)) return 0;
        if (Number.isNaN(effA)) return 1;
        if (Number.isNaN(effB)) return -1;
        return effB - effA;
      });
      // Marca como vigente, dentro de cada código, a primeira com effectiveFrom <= hoje.
      const todayStr = todayISOUTC();
      const currentByCode = {};
      configs.forEach((config) => {
        const effStr = toDateInputValue(config.effectiveFrom);
        config._current = effStr !== '' && effStr <= todayStr && !currentByCode[config.code];
        if (config._current) {
          currentByCode[config.code] = true;
        }
      });
      renderTable();
    } catch (err) {
      emptyState.hidden = false;
      emptyState.textContent = err.message || 'Não foi possível carregar as configurações.';
    }
  }

  function renderRow(config) {
    const tr = document.createElement('tr');
    tr.dataset.id = config._id;
    tr.dataset.code = config.code;
    tr.dataset.effectiveFrom = config.effectiveFrom;
    if (config._current) {
      tr.classList.add('wage-row-current');
    }

    const actionsCell = document.createElement('td');
    actionsCell.className = 'wage-actions';
    const actionsWrapper = document.createElement('div');
    actionsWrapper.className = 'row-actions';

    const badge = config._current ? '<span class="wage-badge">Vigente</span>' : '';

    const editButton = document.createElement('button');
    editButton.type = 'button';
    editButton.className = 'wage-edit';
    editButton.dataset.id = config._id;
    editButton.dataset.effectiveFrom = config.effectiveFrom;
    editButton.textContent = 'Alterar vigência';
    editButton.addEventListener('click', () => openEditModal(editButton));

    const deleteButton = document.createElement('button');
    deleteButton.type = 'button';
    deleteButton.className = 'wage-delete';
    deleteButton.dataset.id = config._id;
    deleteButton.textContent = 'Excluir';

    actionsWrapper.appendChild(editButton);
    actionsWrapper.appendChild(deleteButton);
    actionsCell.appendChild(actionsWrapper);

    tr.innerHTML =
      '<td><code>' + escapeHtml(config.code || '—') + '</code></td>' +
      '<td>' + escapeHtml(config.label || '—') + '</td>' +
      '<td class="numeric">' + escapeHtml(config.quantity ?? '—') + '</td>' +
      '<td class="numeric">' + currencyFormatter.format(config.unitValue || 0) + '</td>' +
      '<td>' + formatConfigDate(config.effectiveFrom) + '</td>' +
      '<td>' + badge + '</td>';
    tr.appendChild(actionsCell);
    return tr;
  }

  function renderTable() {
    tableBody.innerHTML = '';

    if (!configs.length) {
      emptyState.hidden = false;
      emptyState.textContent = 'Nenhuma configuração cadastrada ainda.';
      return;
    }

    emptyState.hidden = true;
    configs.forEach((config) => tableBody.appendChild(renderRow(config)));
  }


  // ---- Usuários do sistema (GET /admin/users) ------------------------------------
  function renderUserRow(user) {
    const tr = document.createElement('tr');
    const isAdmin = user.isAdmin === true;
    const profileClass = isAdmin ? 'source-tag source-tag--admin' : 'source-tag';
    const profileText = isAdmin ? 'Admin' : 'Usuário';

    tr.innerHTML = `
      <td>${[user.name, user.surname].filter(Boolean).join(' ') || '—'}</td>
      <td>${user.email || '—'}</td>
      <td>${user.lastLogin ? dateTimeFormatter.format(new Date(user.lastLogin)) : '—'}</td>
      <td><span class="${profileClass}">${profileText}</span></td>
    `;
    return tr;
  }

  function renderUsers(users) {
    usersTableBody.innerHTML = '';
    if (!users.length) {
      usersEmptyState.hidden = false;
      return;
    }
    usersEmptyState.hidden = true;
    users.forEach((user) => usersTableBody.appendChild(renderUserRow(user)));
  }

  async function loadUsers() {
    try {
      const data = await Api.getAllUsers();
      renderUsers(Array.isArray(data) ? data : []);
    } catch (err) {
      usersEmptyState.hidden = false;
      usersEmptyState.textContent = err.message || 'Não foi possível carregar os usuários.';
    }
  }

  // ---- Criar nova configuração (POST /admin) -------------------------------------
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    setMessages();

    const code = codeSelect.value;
    const unitValue = unitValueInput.value;
    const date = effectiveFromInput.value;

    if (!code) {
      setMessages({ error: 'Selecione a regra da configuração.' });
      return;
    }
    if (unitValue === '' || Number(unitValue) <= 0) {
      setMessages({ error: 'Informe um valor unitário válido (maior que zero).' });
      return;
    }
    if (!date) {
      setMessages({ error: 'Informe a data de início da vigência.' });
      return;
    }

    setLoading(true);
    try {
      const created = await Api.createMealVoucherConfig({
        code,
        unitValue: Number(unitValue),
        date
      });

      form.reset();
      await loadConfigs();
      let msg = 'Configuração "' + escapeHtml(created.label || code) + '" criada com sucesso!';
      msg += formatMealVoucherRevalueMessage(created);
      setMessages({ success: msg });
    } catch (err) {
      setMessages({ error: err.message || 'Não foi possível criar a configuração.' });
    } finally {
      setLoading(false);
    }
  });

  // ---- Editar vigência de configuração de vale-refeição -------------------------
  let editRequestInFlight = false;
  let editConfigId = null;
  let editCurrentEffectiveFrom = null;

  function formatDateBR(isoString) {
    if (!isoString) return '—';
    const d = new Date(isoString);
    if (Number.isNaN(d.getTime())) return '—';
    return new Intl.DateTimeFormat('pt-BR', { timeZone: 'UTC' }).format(d);
  }

  function openEditModal(btn) {
    if (editRequestInFlight) return;

    const configId = btn.getAttribute('data-id');
    const effectiveFrom = btn.getAttribute('data-effective-from');
    const row = btn.closest('tr');

    const currentEffStr = toDateInputValue(effectiveFrom);
    if (!currentEffStr) {
      // Configuração sem vigência válida: não permite alterar vigência.
      return;
    }

    editConfigId = configId;
    editCurrentEffectiveFrom = currentEffStr;

    const valueCell = row.querySelector('td:nth-child(4)');
    const valueText = valueCell ? valueCell.textContent : '';

    const rows = Array.from(tableBody.querySelectorAll('tr'));
    const currentIndex = rows.indexOf(row);
    const code = row.dataset.code;
    let minDate = '';
    let maxDate = todayISOUTC();

    // próxima (mais recente) do MESMO code define o max = vigência − 1 dia
    let nextIdx = currentIndex - 1;
    while (nextIdx >= 0 && rows[nextIdx].dataset.code !== code) nextIdx--;
    if (nextIdx >= 0) {
      const nextEff = rows[nextIdx].dataset.effectiveFrom;
      const nextDate = new Date(nextEff);
      if (!Number.isNaN(nextDate.getTime())) {
        nextDate.setUTCDate(nextDate.getUTCDate() - 1);
        maxDate = nextDate.toISOString().split('T')[0];
      }
    }

    // anterior (mais antiga) do MESMO code define o min = vigência + 1 dia
    let prevIdx = currentIndex + 1;
    while (prevIdx < rows.length && rows[prevIdx].dataset.code !== code) prevIdx++;
    if (prevIdx < rows.length) {
      const prevEff = rows[prevIdx].dataset.effectiveFrom;
      const prevDate = new Date(prevEff);
      if (!Number.isNaN(prevDate.getTime())) {
        prevDate.setUTCDate(prevDate.getUTCDate() + 1);
        minDate = prevDate.toISOString().split('T')[0];
      }
    }

    const valueLabel = document.createElement('div');
    valueLabel.className = 'field';
    valueLabel.innerHTML =
      '<label>Valor unitário (contexto)</label>' +
      '<input type="text" disabled value="' + escapeHtml(valueText) +
      '" style="width:100%;background:var(--surface);border:1px solid var(--line);border-radius:var(--radius);padding:8px;color:var(--ink-soft);">';

    const dateField = document.createElement('div');
    dateField.className = 'field';
    dateField.innerHTML =
      '<label>Nova vigência</label>' +
      '<input type="date" id="edit-config-date" value="' + escapeHtml(toDateInputValue(effectiveFrom)) +
      '" min="' + escapeHtml(minDate) + '" max="' + escapeHtml(maxDate) + '" style="width:100%;">';

    const hint = document.createElement('p');
    hint.className = 'hint';
    hint.textContent =
      'Mudar a vigência recalcula os vales-refeição do período entre a data antiga e a nova. ' +
      'A data não pode ser futura nem igual à atual, e deve ficar entre a vigência da configuração anterior e da próxima da mesma regra.';

    const errorBox = document.createElement('div');
    errorBox.id = 'edit-config-error';
    errorBox.className = 'error-box';
    errorBox.hidden = true;

    const modal = createModal({
      title: 'Alterar vigência do vale-refeição',
      body: '',
      onClose: function () {
        editRequestInFlight = false;
        editConfigId = null;
        editCurrentEffectiveFrom = null;
      }
    });

    const modalBody = modal.el.querySelector('.modal-body');
    modalBody.appendChild(valueLabel);
    modalBody.appendChild(dateField);
    modalBody.appendChild(hint);
    modalBody.appendChild(errorBox);

    const dateInput = modalBody.querySelector('#edit-config-date');
    const errorBoxEl = modalBody.querySelector('#edit-config-error');

    function setEditError(msg) {
      errorBoxEl.textContent = msg;
      errorBoxEl.hidden = !msg;
    }

    const confirmBtn = document.createElement('button');
    confirmBtn.type = 'button';
    confirmBtn.className = 'primary-button';
    confirmBtn.textContent = 'Confirmar alteração';
    confirmBtn.style.marginTop = '12px';

    confirmBtn.addEventListener('click', async function () {
      try {
        if (editRequestInFlight) return;
        if (!dateInput) {
          setEditError('Erro interno: campo de data não encontrado.');
          return;
        }
        const newDate = dateInput.value;
        if (!newDate) {
          setEditError('Informe a nova data de vigência.');
          return;
        }

        const currentMs = new Date(editCurrentEffectiveFrom).getTime();
        const newMs = new Date(newDate + 'T00:00:00Z').getTime();

        const todayMs = new Date();
        todayMs.setHours(0, 0, 0, 0);

        if (newMs === currentMs) {
          setEditError('A data é igual à vigência atual. Nada a alterar.');
          return;
        }
        if (newMs > todayMs.getTime()) {
          setEditError('A data de vigência não pode ser futura.');
          return;
        }

        const confirmModal = createModal({
          title: 'Confirmar alteração de vigência',
          body:
            '<p>De <strong>' + escapeHtml(formatDateBR(editCurrentEffectiveFrom)) +
            '</strong> para <strong>' + escapeHtml(formatDateBR(newDate)) + '</strong>.</p>' +
            '<p>Os vales-refeição desse período serão recalculados.</p>',
          onClose: function () { }
        });

        const confirmYes = document.createElement('button');
        confirmYes.type = 'button';
        confirmYes.className = 'primary-button';
        confirmYes.textContent = 'Sim, alterar';

        const confirmBody = confirmModal.el.querySelector('.modal-body');
        confirmBody.appendChild(confirmYes);

        confirmYes.addEventListener('click', async function () {
          confirmModal.close();

          editRequestInFlight = true;
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Atualizando…';

          const originalClose = modal.close;
          modal.close = function () { };

          try {
            const result = await Api.updateMealVoucherConfig(editConfigId, { effectiveFrom: newDate });

            modal.close = originalClose;
            modal.close();
            await loadConfigs();
            let msg = 'Vigência atualizada.';
            msg += formatMealVoucherRevalueMessage(result);
            setMessages({ success: msg });

            editRequestInFlight = false;
            editConfigId = null;
            editCurrentEffectiveFrom = null;
          } catch (err) {
            modal.close = originalClose;
            setEditError(err.message || 'Não foi possível atualizar a vigência.');
            editRequestInFlight = false;
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirmar alteração';
          }
        });

        confirmModal.open();
      } catch (err) {
        setEditError(err.message || 'Erro inesperado ao abrir confirmação.');
        editRequestInFlight = false;
        confirmBtn.disabled = false;
        confirmBtn.textContent = 'Confirmar alteração';
      }
    });

    modalBody.appendChild(confirmBtn);

    modal.open();
  }

  // ---- Excluir configuração de vale-refeição -------------------------------------
  async function deleteMealVoucherConfig(btn) {
    if (editRequestInFlight) return;

    const configId = btn.getAttribute('data-id');
    const label = btn.textContent;

    btn.disabled = true;
    btn.textContent = 'Excluindo…';

    try {
      await Api.deleteMealVoucherConfig(configId);
      setMessages({ success: 'Configuração de vale-refeição excluída com sucesso!' });
      await loadConfigs();
    } catch (err) {
      setMessages({ error: err.message || 'Não foi possível excluir a configuração.' });
    } finally {
      btn.disabled = false;
      btn.textContent = label;
    }
  }

  // ---- Delegação de cliques na tabela de configurações ----------------------------
  tableBody.addEventListener('click', function (event) {
    const editBtn = event.target.closest('.wage-edit');
    if (editBtn) {
      openEditModal(editBtn);
      return;
    }

    const deleteBtn = event.target.closest('.wage-delete');
    if (deleteBtn) {
      deleteMealVoucherConfig(deleteBtn);
    }
  });

  loadConfigs();
  loadUsers();
});
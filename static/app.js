document.addEventListener('DOMContentLoaded', () => {
  // Mobile sidebar drawer toggle
  const menuBtn = document.getElementById('mobile-menu-btn');
  const sidebar = document.getElementById('app-sidebar');
  if (menuBtn && sidebar) {
    menuBtn.addEventListener('click', () => {
      const isOpen = sidebar.classList.toggle('open');
      menuBtn.setAttribute('aria-expanded', isOpen ? 'true' : 'false');
    });
  }

  // Dismissible flash alerts
  document.querySelectorAll('[data-dismiss-flash]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const box = btn.closest('.flash');
      if (box) box.remove();
    });
  });

  // Pre-configured student email quick-fill buttons
  const studentEmailInput = document.getElementById('student-email');
  const studentPasswordInput = document.getElementById('student-password');
  document.querySelectorAll('[data-fill-student]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const email = btn.getAttribute('data-fill-student') || '';
      if (studentEmailInput && !studentEmailInput.disabled) {
        studentEmailInput.value = email;
        if (studentPasswordInput && !studentPasswordInput.disabled) {
          studentPasswordInput.focus();
        }
      }
    });
  });

  // Non-blocking <dialog> confirmation for destructive actions (replaces window.confirm)
  const dialog = document.getElementById('confirm-dialog');
  const dialogMessage = document.getElementById('confirm-dialog-message');
  const dialogCancel = document.getElementById('confirm-dialog-cancel');
  const dialogConfirm = document.getElementById('confirm-dialog-submit');
  let pendingForm = null;

  if (dialog && dialogMessage && dialogCancel && dialogConfirm) {
    document.querySelectorAll('form[data-confirm]').forEach((form) => {
      form.addEventListener('submit', (e) => {
        if (form.dataset.confirmed === 'true') return;
        e.preventDefault();
        pendingForm = form;
        dialogMessage.textContent = form.getAttribute('data-confirm') || 'Are you sure you want to proceed?';
        if (typeof dialog.showModal === 'function') {
          dialog.showModal();
        } else {
          form.dataset.confirmed = 'true';
          form.submit();
        }
      });
    });

    dialogCancel.addEventListener('click', () => {
      pendingForm = null;
      dialog.close();
    });

    dialogConfirm.addEventListener('click', () => {
      if (pendingForm) {
        pendingForm.dataset.confirmed = 'true';
        const target = pendingForm;
        pendingForm = null;
        dialog.close();
        target.submit();
      }
    });
  }
});

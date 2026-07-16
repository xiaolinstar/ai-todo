import { handleApiError } from '../../lib/error-handler';
import { createContact, searchContacts } from '../../lib/api';
import { uniqueContactCompanies, uniqueContactTitles } from '../../lib/content-prefs';

Page({
  data: {
    displayName: '',
    company: '',
    title: '',
    email: '',
    phone: '',
    notes: '',
    companySuggestions: [] as string[],
    titleSuggestions: [] as string[],
    notesExpanded: false,
    submitting: false,
  },

  onLoad() {
    this.loadSuggestions();
  },

  loadSuggestions() {
    searchContacts()
      .then((response) => {
        if (!response.ok || !response.data) return;
        this.setData({
          companySuggestions: uniqueContactCompanies(response.data.items).slice(0, 8),
          titleSuggestions: uniqueContactTitles(response.data.items).slice(0, 8),
        });
      })
      .catch(() => {
        // Suggestions are optional.
      });
  },

  onDisplayNameInput(e: { detail: { value: string } }) {
    this.setData({ displayName: e.detail.value });
  },

  onCompanyInput(e: { detail: { value: string } }) {
    this.setData({ company: e.detail.value });
  },

  onTitleInput(e: { detail: { value: string } }) {
    this.setData({ title: e.detail.value });
  },

  onSelectCompanySuggestion(e: { currentTarget: { dataset: { value: string } } }) {
    const value = e.currentTarget.dataset.value;
    if (value) {
      this.setData({ company: value });
    }
  },

  onSelectTitleSuggestion(e: { currentTarget: { dataset: { value: string } } }) {
    const value = e.currentTarget.dataset.value;
    if (value) {
      this.setData({ title: value });
    }
  },

  onEmailInput(e: { detail: { value: string } }) {
    this.setData({ email: e.detail.value });
  },

  onPhoneInput(e: { detail: { value: string } }) {
    this.setData({ phone: e.detail.value });
  },

  onNotesInput(e: { detail: { value: string } }) {
    this.setData({ notes: e.detail.value });
  },

  toggleNotes() {
    this.setData({ notesExpanded: !this.data.notesExpanded });
  },

  onSubmit() {
    const displayName = this.data.displayName.trim();
    if (!displayName) {
      wx.showToast({ title: '请输入姓名', icon: 'none' });
      return;
    }

    const methods: Array<{ type: string; value: string; isPrimary?: boolean }> = [];
    const email = this.data.email.trim();
    const phone = this.data.phone.trim();
    if (email) {
      methods.push({ type: 'email', value: email, isPrimary: true });
    }
    if (phone) {
      methods.push({ type: 'phone', value: phone, isPrimary: true });
    }

    const payload: {
      displayName: string;
      company?: string;
      title?: string;
      notes?: string;
      methods?: Array<{ type: string; value: string; isPrimary?: boolean }>;
    } = { displayName };

    for (const key of ['company', 'title', 'notes'] as const) {
      const value = this.data[key].trim();
      if (value) {
        payload[key] = value;
      }
    }

    if (methods.length > 0) {
      payload.methods = methods;
    }

    this.setData({ submitting: true });
    createContact(payload)
      .then((response) => {
        this.setData({ submitting: false });
        if (!response.ok) {
          handleApiError(response.error, '添加失败');
          return;
        }
        wx.showToast({ title: '已添加', icon: 'success' });
        setTimeout(() => wx.navigateBack(), 500);
      })
      .catch(() => {
        this.setData({ submitting: false });
        wx.showToast({ title: '网络错误', icon: 'none' });
      });
  },
});

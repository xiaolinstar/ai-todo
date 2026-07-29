import { handleApiError } from '../../lib/error-handler';
import {
  createCompany,
  createContact,
  fetchCompanies,
  searchContacts,
  type CompanySummary,
} from '../../lib/api';
import { uniqueContactTitles } from '../../lib/content-prefs';

Page({
  data: {
    displayName: '',
    company: '无公司',
    companyId: '',
    companyDraft: '',
    companies: [] as CompanySummary[],
    companyNames: ['无公司'] as string[],
    title: '',
    email: '',
    phone: '',
    notes: '',
    titleSuggestions: [] as string[],
    notesExpanded: false,
    submitting: false,
  },

  onLoad() {
    this.loadSuggestions();
  },

  loadSuggestions() {
    fetchCompanies()
      .then((response) => {
        if (!response.ok || !response.data) return;
        this.setData({
          companies: response.data.items,
          companyNames: ['无公司', ...response.data.items.map((item) => item.name)],
        });
      })
      .catch(() => {});
    searchContacts()
      .then((response) => {
        if (!response.ok || !response.data) return;
        this.setData({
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

  onCompanyPickerChange(e: { detail: { value: string } }) {
    const index = Number(e.detail.value);
    const company = index > 0 ? this.data.companies[index - 1] : undefined;
    this.setData({ company: company?.name || '无公司', companyId: company?.id || '' });
  },

  onCompanyDraftInput(e: { detail: { value: string } }) {
    this.setData({ companyDraft: e.detail.value });
  },

  onQuickCreateCompany() {
    const name = this.data.companyDraft.trim();
    if (!name) return wx.showToast({ title: '请输入公司名称', icon: 'none' });
    createCompany(name)
      .then((response) => {
        if (!response.ok || !response.data) return handleApiError(response.error, '创建失败');
        const company = response.data.company;
        const companies = this.data.companies.some((item: CompanySummary) => item.id === company.id)
          ? this.data.companies
          : [...this.data.companies, company];
        this.setData({
          companies,
          companyNames: ['无公司', ...companies.map((item: CompanySummary) => item.name)],
          company: company.name,
          companyId: company.id,
          companyDraft: '',
        });
      })
      .catch(() => wx.showToast({ title: '网络错误', icon: 'none' }));
  },

  onTitleInput(e: { detail: { value: string } }) {
    this.setData({ title: e.detail.value });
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
      companyId?: string;
      title?: string;
      notes?: string;
      methods?: Array<{ type: string; value: string; isPrimary?: boolean }>;
    } = { displayName };

    if (this.data.companyId) payload.companyId = this.data.companyId;
    for (const key of ['title', 'notes'] as const) {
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

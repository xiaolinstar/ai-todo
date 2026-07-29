import {
  createCompany,
  deleteCompany,
  fetchCompanies,
  mergeCompany,
  setCompanyArchived,
  type CompanySummary,
  updateCompany,
} from '../../lib/api';
import { handleApiError } from '../../lib/error-handler';

Page({
  data: { items: [] as CompanySummary[], name: '', loading: true, saving: false },
  onShow() {
    this.load();
  },
  load() {
    this.setData({ loading: true });
    fetchCompanies(true)
      .then((response) => {
        this.setData({ loading: false });
        if (!response.ok || !response.data) return handleApiError(response.error, '加载失败');
        this.setData({ items: response.data.items });
      })
      .catch(() => this.setData({ loading: false }));
  },
  onNameInput(e: { detail: { value: string } }) {
    this.setData({ name: e.detail.value });
  },
  onCreate() {
    const name = this.data.name.trim();
    if (!name || this.data.saving) return;
    this.setData({ saving: true });
    createCompany(name)
      .then((response) => {
        this.setData({ saving: false });
        if (!response.ok) return handleApiError(response.error, '创建失败');
        this.setData({ name: '' });
        this.load();
      })
      .catch(() => this.setData({ saving: false }));
  },
  onToggleArchived(e: { currentTarget: { dataset: { id: string; archived: boolean } } }) {
    const { id, archived } = e.currentTarget.dataset;
    setCompanyArchived(id, !archived).then((response) => {
      if (!response.ok) return handleApiError(response.error, '操作失败');
      this.load();
    });
  },
  onRename(e: { currentTarget: { dataset: { id: string; name: string } } }) {
    const { id, name } = e.currentTarget.dataset;
    const showEditableModal = wx.showModal as unknown as (options: {
      title: string;
      editable: boolean;
      content: string;
      success: (result: { confirm: boolean; content?: string }) => void;
    }) => void;
    showEditableModal({
      title: '公司改名',
      editable: true,
      content: name,
      success: (result) => {
        const nextName = (result.content || '').trim();
        if (!result.confirm || !nextName || nextName === name) return;
        updateCompany(id, nextName).then((response) => {
          if (!response.ok) return handleApiError(response.error, '改名失败');
          this.load();
        });
      },
    });
  },
  onMerge(e: { currentTarget: { dataset: { id: string } } }) {
    const sourceId = e.currentTarget.dataset.id;
    const targets = this.data.items.filter(
      (item: CompanySummary) => item.id !== sourceId && item.status === 'active',
    );
    if (!targets.length) return wx.showToast({ title: '没有可合并的目标公司', icon: 'none' });
    wx.showActionSheet({
      itemList: targets.map((item: CompanySummary) => item.name),
      success: (result) => {
        const target = targets[result.tapIndex];
        if (!target) return;
        wx.showModal({
          title: '确认合并',
          content: `联系人将迁移到“${target.name}”，源公司会标记为已合并。`,
          success: (confirm) => {
            if (!confirm.confirm) return;
            mergeCompany(sourceId, target.id).then((response) => {
              if (!response.ok) return handleApiError(response.error, '合并失败');
              this.load();
            });
          },
        });
      },
    });
  },
  onDelete(e: { currentTarget: { dataset: { id: string; name: string } } }) {
    const { id, name } = e.currentTarget.dataset;
    wx.showModal({
      title: '删除公司',
      content: `仅未被联系人使用时可删除“${name}”。`,
      confirmText: '删除',
      confirmColor: '#FF3B30',
      success: (result) => {
        if (!result.confirm) return;
        deleteCompany(id).then((response) => {
          if (!response.ok) return handleApiError(response.error, '无法删除');
          this.load();
        });
      },
    });
  },
});

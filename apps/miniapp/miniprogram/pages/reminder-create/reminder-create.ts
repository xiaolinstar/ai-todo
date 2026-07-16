import { handleApiError } from '../../lib/error-handler';
import { loadAccountDay } from '../../lib/account-day';
import { addReminderTrackEntry, createReminder, fetchTags } from '../../lib/api';
import type { ContactSummary, TagSummary } from '../../lib/api';
import { combineDateTime, formatTrackDateLabel } from '../../lib/format';
import { todoPageThemeData } from '../../lib/theme';
import { loadWechatNotificationPrefs, requestReminderNotification } from '../../lib/wechat-notify';

interface TagOption extends TagSummary {
  selected: boolean;
}

Page({
  data: {
    ...todoPageThemeData(),
    title: '',
    titleTextareaHeight: titleTextareaHeight(''),
    notes: '',
    notesExpanded: false,
    tagsExpanded: false,
    selectedTags: [] as TagSummary[],
    allTagOptions: [] as TagSummary[],
    tagOptions: [] as TagOption[],
    tagSummary: '添加',
    trackInput: '',
    trackDatePrefix: '',
    hasDue: false,
    dueDate: '',
    dueTime: '',
    notifyEnabled: true,
    notifyAvailable: false,
    reminderTemplateId: '',
    selectedContact: null as ContactSummary | null,
    accountTimezone: '',
    submitting: false,
  },

  onLoad() {
    loadAccountDay().then(({ today, timezone, nowTime }) => {
      this.setData({
        accountTimezone: timezone,
        dueDate: today,
        dueTime: nowTime,
        trackDatePrefix: `${formatTrackDateLabel(timezone)} `,
      });
    });
    loadWechatNotificationPrefs().then((prefs) => {
      this.setData({
        notifyAvailable: prefs.notifyAvailable,
        notifyEnabled: prefs.notifyEnabled,
        reminderTemplateId: prefs.reminderTemplateId,
      });
    });
    this.loadTagOptions();
  },

  onTitleInput(e: { detail: { value: string } }) {
    this.setData({
      title: e.detail.value,
      titleTextareaHeight: titleTextareaHeight(e.detail.value),
    });
  },

  onNotesInput(e: { detail: { value: string } }) {
    this.setData({ notes: e.detail.value });
  },

  toggleNotes() {
    this.setData({ notesExpanded: !this.data.notesExpanded });
  },

  toggleTags() {
    this.setData({ tagsExpanded: !this.data.tagsExpanded });
  },

  loadTagOptions() {
    fetchTags({ limit: 50 }).then((response) => {
      if (!response.ok || !response.data) {
        return;
      }
      this.setData({
        allTagOptions: response.data.items,
        tagOptions: markTagOptions(response.data.items, this.data.selectedTags),
        tagSummary: formatTagSummary(this.data.selectedTags, response.data.items.length),
      });
    });
  },

  onTagTap(e: { currentTarget: { dataset: { id?: string } } }) {
    const id = e.currentTarget.dataset.id || '';
    if (!id) return;
    const selectedTags = this.data.selectedTags as TagSummary[];
    const existing = selectedTags.find((tag) => tag.id === id);
    if (existing) {
      const nextSelected = selectedTags.filter((tag) => tag.id !== id);
      this.setData({
        selectedTags: nextSelected,
        tagOptions: markTagOptions(this.data.allTagOptions, nextSelected),
        tagSummary: formatTagSummary(nextSelected, this.data.allTagOptions.length),
      });
      return;
    }
    if (selectedTags.length >= 5) {
      wx.showToast({ title: '每条提醒最多 5 个标签', icon: 'none' });
      return;
    }
    const picked = (this.data.tagOptions as TagOption[]).find((tag) => tag.id === id);
    if (!picked) return;
    const nextSelected = [...selectedTags, toTagSummary(picked)];
    this.setData({
      selectedTags: nextSelected,
      tagOptions: markTagOptions(this.data.allTagOptions, nextSelected),
      tagSummary: formatTagSummary(nextSelected, this.data.allTagOptions.length),
    });
  },

  goTagSettings() {
    wx.navigateTo({ url: '/pages/settings-tags/settings-tags' });
  },

  onTrackInput(e: { detail: { value: string } }) {
    this.setData({ trackInput: e.detail.value });
  },

  onDueToggle(e: { detail: { value: boolean } }) {
    this.setData({ hasDue: e.detail.value });
  },

  onNotifyToggle(e: { detail: { value: boolean } }) {
    this.setData({ notifyEnabled: e.detail.value });
  },

  onDateChange(e: { detail: { value: string } }) {
    this.setData({ dueDate: e.detail.value });
  },

  onTimeChange(e: { detail: { value: string } }) {
    this.setData({ dueTime: e.detail.value });
  },

  pickContact() {
    wx.navigateTo({
      url: '/pages/contact-picker/contact-picker',
      events: {
        selectContact: (data: unknown) => {
          this.setData({ selectedContact: data as ContactSummary });
        },
      },
    });
  },

  clearContact() {
    this.setData({ selectedContact: null });
  },

  onSubmit() {
    const title = this.data.title.trim();
    if (!title) {
      wx.showToast({ title: '请输入标题', icon: 'none' });
      return;
    }

    const payload: {
      title: string;
      notes?: string;
      dueAt?: string;
      wechatNotifyRequested?: boolean;
      contactIds?: string[];
      tagNames?: string[];
    } = {
      title,
      wechatNotifyRequested:
        this.data.hasDue && this.data.notifyAvailable && this.data.notifyEnabled,
    };
    const notes = this.data.notes.trim();
    if (notes) {
      payload.notes = notes;
    }
    if (this.data.selectedTags.length > 0) {
      payload.tagNames = this.data.selectedTags.map((tag: TagSummary) => tag.name);
    }
    if (this.data.hasDue) {
      payload.dueAt = combineDateTime(
        this.data.dueDate,
        this.data.dueTime,
        this.data.accountTimezone || undefined,
      );
    }
    if (this.data.selectedContact) {
      payload.contactIds = [this.data.selectedContact.id];
    }

    const trackText = this.data.trackInput.trim();
    if (trackText.length > 30) {
      wx.showToast({ title: '跟踪内容最多 30 字', icon: 'none' });
      return;
    }

    this.setData({ submitting: true });
    createReminder(payload)
      .then(async (response) => {
        this.setData({ submitting: false });
        if (!response.ok) {
          handleApiError(response.error, '创建失败');
          return;
        }
        await this.afterCreate(response.data?.reminder.id, trackText);
        setTimeout(() => wx.navigateBack(), 500);
      })
      .catch(() => {
        this.setData({ submitting: false });
        wx.showToast({ title: '网络错误', icon: 'none' });
      });
  },

  async afterCreate(reminderId: string | undefined, trackText: string) {
    if (!reminderId) {
      wx.showToast({ title: '已创建', icon: 'success' });
      return;
    }
    let trackFailed = false;
    if (trackText) {
      const response = await addReminderTrackEntry(reminderId, trackText);
      trackFailed = !response.ok;
    }
    await this.notifyAfterSave(reminderId, trackFailed);
  },

  async notifyAfterSave(reminderId?: string, trackFailed = false) {
    const shouldNotify =
      Boolean(reminderId) &&
      this.data.hasDue &&
      this.data.notifyEnabled &&
      this.data.notifyAvailable &&
      Boolean(this.data.reminderTemplateId);

    if (!shouldNotify || !reminderId) {
      wx.showToast({ title: trackFailed ? '已创建，进展添加失败' : '已创建', icon: 'success' });
      return;
    }

    try {
      const { accepted } = await requestReminderNotification({
        reminderId,
        templateId: this.data.reminderTemplateId,
        enabled: true,
      });
      wx.showToast({
        title: trackFailed
          ? '已创建，进展添加失败'
          : accepted
            ? '已创建并开启提醒'
            : '已创建，未开启微信提醒',
        icon: accepted ? 'success' : 'none',
      });
    } catch {
      wx.showToast({ title: '已创建，提醒授权同步失败', icon: 'none' });
    }
  },
});

function markTagOptions(options: TagSummary[], selected: TagSummary[]): TagOption[] {
  const selectedIds = new Set(selected.map((tag) => tag.id));
  return options.map((tag) => ({ ...tag, selected: selectedIds.has(tag.id) }));
}

function toTagSummary(tag: TagSummary): TagSummary {
  return {
    id: tag.id,
    name: tag.name,
    color: tag.color,
    usageCount: tag.usageCount,
    createdAt: tag.createdAt,
    updatedAt: tag.updatedAt,
    lastUsedAt: tag.lastUsedAt,
  };
}

function formatTagSummary(selected: TagSummary[], totalCount: number): string {
  if (selected.length > 0) {
    return selected.length === 1 ? selected[0].name : `已选 ${selected.length} 个`;
  }
  return totalCount > 0 ? '添加' : '去我的创建';
}

function titleTextareaHeight(title: string): number {
  const lines = Math.min(5, Math.max(2, Math.ceil(title.trim().length / 18)));
  return 32 + lines * 45;
}

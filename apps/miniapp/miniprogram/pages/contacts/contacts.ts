import { deleteContact, searchContacts } from '../../lib/api';
import type { ContactSummary } from '../../lib/api';
import {
  buildContactSubtitle,
  loadContentPrefs,
  saveContentPrefs,
  sortContacts,
  uniqueContactCompanies,
  type ContactSortMode,
  type ContactsContentPrefs,
} from '../../lib/content-prefs';
import { avatarColor, getInitial } from '../../lib/format';
import { SwipeListGesture, withSwipeRow, type SwipeListRowState } from '../../lib/swipe-list';
import { updateTabBarSelected } from '../../lib/tab-bar';
import { buildAppShareOptions, buildAppShareTimelineOptions } from '../../lib/share';

interface ContactViewBase extends ContactSummary {
  subtitle: string;
  initial: string;
  avatarColor: string;
}

type ContactView = ContactViewBase & SwipeListRowState;

interface CompanyFilterOption {
  label: string;
}

const SORT_OPTIONS: Array<{ mode: ContactSortMode; label: string }> = [
  { mode: 'smart', label: '智能' },
  { mode: 'name', label: '姓名' },
  { mode: 'company', label: '公司' },
];

Page({
  data: {
    query: '',
    loading: false,
    loaded: false,
    error: '',
    totalCount: 0,
    sortMode: 'smart' as ContactSortMode,
    sortOptions: SORT_OPTIONS,
    companyFilter: '',
    companyFilters: [] as CompanyFilterOption[],
    rawItems: [] as ContactSummary[],
    items: [] as ContactView[],
  },

  _swipeList: null as SwipeListGesture<ContactView> | null,

  onLoad() {
    this._swipeList = new SwipeListGesture<ContactView>({
      getItems: () => this.data.items,
      setItems: (items) => this.setData({ items }),
      isDisabled: (item) => item.deleting || item.exiting,
      getDeleteModal: (item) => ({
        title: '删除联系人',
        content: `确定删除“${item.displayName}”？`,
      }),
      requestDelete: async (id) => {
        const response = await deleteContact(id);
        return {
          ok: Boolean(response.ok),
          message: response.error?.message,
        };
      },
      openEdit: (id) => {
        wx.navigateTo({ url: `/pages/contact-edit/contact-edit?id=${encodeURIComponent(id)}` });
      },
    });
    this._swipeList.updateDeleteActionWidth();
  },

  onShareAppMessage() {
    return buildAppShareOptions();
  },

  onShareTimeline() {
    return buildAppShareTimelineOptions();
  },

  onShow() {
    updateTabBarSelected(2);
    this._swipeList?.updateDeleteActionWidth();
    this.loadContacts();
  },

  onPullDownRefresh() {
    this.loadContacts(this.data.query.trim()).finally(() => wx.stopPullDownRefresh());
  },

  onQueryInput(e: { detail: { value: string } }) {
    this.setData({ query: e.detail.value });
  },

  onSearch() {
    this.loadContacts(this.data.query.trim());
  },

  onClearSearch() {
    this.setData({ query: '' });
    this.loadContacts();
  },

  loadContacts(query?: string) {
    this.setData({ loading: true, error: '' });
    return Promise.all([searchContacts(query), loadContentPrefs()])
      .then(([response, prefs]) => {
        if (!response.ok || !response.data) {
          this.setData({
            loading: false,
            loaded: true,
            error: response.error?.message || '加载失败',
          });
          return;
        }
        const rawItems = response.data.items;
        this.setData({
          loading: false,
          loaded: true,
          totalCount: response.data.totalCount,
          sortMode: prefs.contacts.sortMode,
          rawItems,
          companyFilter: this.normalizeCompanyFilter(this.data.companyFilter, rawItems),
          companyFilters: this.buildCompanyFilters(rawItems),
        });
        this.applyVisibleContacts(prefs.contacts);
      })
      .catch(() => {
        this.setData({ loading: false, loaded: true, error: '无法连接 API' });
      });
  },

  applyVisibleContacts(prefs?: ContactsContentPrefs) {
    const contactPrefs =
      prefs || ({ sortMode: this.data.sortMode, showHandleInList: false } as ContactsContentPrefs);
    const filtered = this.filterContactsByCompany(this.data.rawItems, this.data.companyFilter);
    const sorted = sortContacts(filtered, this.data.sortMode);
    this.setData({
      items: sorted.map((item) =>
        withSwipeRow<ContactViewBase>({
          ...item,
          subtitle: buildContactSubtitle(item, contactPrefs),
          initial: getInitial(item.displayName),
          avatarColor: avatarColor(item.displayName),
        }),
      ),
    });
  },

  buildCompanyFilters(items: ContactSummary[]): CompanyFilterOption[] {
    const companies = uniqueContactCompanies(items);
    return companies.map((company) => ({ label: company }));
  },

  normalizeCompanyFilter(filter: string, items: ContactSummary[]): string {
    const companies = uniqueContactCompanies(items);
    return companies.includes(filter) ? filter : '';
  },

  filterContactsByCompany(items: ContactSummary[], filter: string): ContactSummary[] {
    if (!filter) {
      return items;
    }
    return items.filter((item) => (item.company || '').trim() === filter);
  },

  onChangeSort(e: { currentTarget: { dataset: { mode: ContactSortMode } } }) {
    const mode = e.currentTarget.dataset.mode;
    if (!mode || mode === this.data.sortMode) return;
    this.setData({ sortMode: mode }, () => this.applyVisibleContacts());
    saveContentPrefs({ contacts: { sortMode: mode } }).catch(() => {
      // Local preference failure should not block sorting.
    });
  },

  onSelectCompany(e: { currentTarget: { dataset: { company: string } } }) {
    const company = e.currentTarget.dataset.company;
    if (!company) return;
    this.setData({ companyFilter: company === this.data.companyFilter ? '' : company }, () =>
      this.applyVisibleContacts(),
    );
  },

  onRowTouchStart(e: {
    currentTarget: { dataset: { id: string } };
    touches: Array<{ clientX: number; clientY: number }>;
  }) {
    this._swipeList?.onRowTouchStart(e);
  },

  onSwipeMove(e: {
    currentTarget: { dataset: { id: string } };
    touches: Array<{ clientX: number; clientY: number }>;
  }) {
    this._swipeList?.onSwipeMove(e);
  },

  onRowTouchEnd(e: {
    currentTarget: { dataset: { id: string } };
    changedTouches?: Array<{ clientX: number; clientY: number }>;
  }) {
    this._swipeList?.onRowTouchEnd(e);
  },

  onDeleteTap(e: { currentTarget: { dataset: { id: string } } }) {
    this._swipeList?.onDeleteTap(e);
  },
});

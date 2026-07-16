import { loadAccountDay } from '../../lib/account-day';
import {
  deleteCalendarEvent,
  fetchCalendarByDate,
  fetchCalendarRange,
  fetchCalendarToday,
  type CalendarEventSummary,
} from '../../lib/api';
import {
  buildMonthGrid,
  buildWeekStrip,
  eventAccentColor,
  formatEventTimeRange,
  formatIsoDateLabel,
  formatMonthYear,
  formatWeekdayLong,
  isTodayIsoDate,
  monthRangeForIsoDate,
  shiftIsoDate,
  splitIsoDateTime,
  weekRangeForIsoDate,
  type MonthDayItem,
  type WeekDayItem,
} from '../../lib/format';
import { loadContentPrefs } from '../../lib/content-prefs';
import { SwipeListGesture, withSwipeRow, type SwipeListRowState } from '../../lib/swipe-list';
import { updateTabBarSelected } from '../../lib/tab-bar';
import { buildAppShareOptions, buildAppShareTimelineOptions } from '../../lib/share';
import {
  deriveNotifyUi,
  enableWechatNotifyForTarget,
  loadWechatNotificationPrefs,
} from '../../lib/wechat-notify';

interface EventView extends CalendarEventSummary, SwipeListRowState {
  timeLabel: string;
  contactNames: string;
  accentColor: string;
  showEnableButton: boolean;
  showEnabledLabel: boolean;
  showAwaitingBadge: boolean;
}

type CalendarViewMode = 'day' | 'week' | 'month';

const VIEW_MODE_LABELS: Record<CalendarViewMode, string> = {
  day: '日',
  week: '周',
  month: '月',
};

const VIEW_MODES = (Object.keys(VIEW_MODE_LABELS) as CalendarViewMode[]).map((mode) => ({
  mode,
  label: VIEW_MODE_LABELS[mode],
}));

const MONTH_WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六'];

function shiftMonthIsoDate(isoDate: string, offset: number): string {
  const [year, month, day] = isoDate.split('-').map((part) => parseInt(part, 10));
  const targetMonthStart = new Date(year, month - 1 + offset, 1);
  const lastDay = new Date(
    targetMonthStart.getFullYear(),
    targetMonthStart.getMonth() + 1,
    0,
  ).getDate();
  const nextDay = Math.min(day, lastDay);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${targetMonthStart.getFullYear()}-${pad(targetMonthStart.getMonth() + 1)}-${pad(nextDay)}`;
}

Page({
  data: {
    loading: false,
    loaded: false,
    error: '',
    selectedDate: '',
    dateLabel: '',
    monthLabel: '',
    weekdayLabel: '',
    listHeader: '今日安排',
    isToday: true,
    timezone: '',
    viewMode: 'month' as CalendarViewMode,
    viewModes: VIEW_MODES,
    monthWeekdays: MONTH_WEEKDAYS,
    weekDays: [] as WeekDayItem[],
    monthDays: [] as MonthDayItem[],
    events: [] as EventView[],
    notifyAvailable: false,
    reminderTemplateId: '',
  },

  _swipeList: null as SwipeListGesture<EventView> | null,
  _pendingEventId: '',

  onLoad(options: { eventId?: string }) {
    const eventId = (options?.eventId || '').trim();
    if (eventId) {
      this._pendingEventId = eventId;
    }
    this._swipeList = new SwipeListGesture<EventView>({
      getItems: () => this.data.events,
      setItems: (events) => this.setData({ events }),
      isDisabled: (item) => item.deleting || item.exiting,
      getDeleteModal: (item) => ({
        title: '删除日程',
        content: `确定删除“${item.title}”？`,
      }),
      requestDelete: async (id) => {
        const response = await deleteCalendarEvent(id);
        return {
          ok: Boolean(response.ok),
          message: response.error?.message,
        };
      },
      openEdit: (id) => {
        wx.navigateTo({ url: `/pages/event-edit/event-edit?id=${encodeURIComponent(id)}` });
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
    updateTabBarSelected(1);
    this._swipeList?.updateDeleteActionWidth();
    loadContentPrefs().then((prefs) => {
      const openToday = prefs.calendar.selectTodayOnOpen;
      if (openToday) {
        return loadAccountDay().then(({ today }) => {
          this.setData({ selectedDate: today }, () =>
            this.loadEvents().then(() => this.openPendingEventIfNeeded()),
          );
        });
      }
      this.loadEvents().then(() => this.openPendingEventIfNeeded());
    });
  },

  openPendingEventIfNeeded() {
    const eventId = this._pendingEventId;
    if (!eventId) {
      return;
    }
    this._pendingEventId = '';
    wx.navigateTo({
      url: `/pages/event-edit/event-edit?id=${encodeURIComponent(eventId)}`,
    });
  },

  onPullDownRefresh() {
    this.loadEvents().finally(() => wx.stopPullDownRefresh());
  },

  loadEvents() {
    this.setData({ loading: true, error: '' });

    return Promise.all([loadAccountDay(), loadWechatNotificationPrefs()])
      .then(([{ timezone, today: accountToday }, notifyPrefs]) => {
        const selectedDate = this.data.selectedDate || accountToday;
        const viewMode = this.data.viewMode;
        const range =
          viewMode === 'month'
            ? monthRangeForIsoDate(selectedDate)
            : viewMode === 'week'
              ? weekRangeForIsoDate(selectedDate)
              : { from: selectedDate, to: selectedDate };

        const eventsRequest =
          viewMode === 'day' && isTodayIsoDate(selectedDate, accountToday)
            ? fetchCalendarToday()
            : viewMode === 'day'
              ? fetchCalendarByDate(selectedDate)
              : fetchCalendarRange(range.from, range.to);

        return eventsRequest.then((eventsRes) => {
          if (!eventsRes.ok || !eventsRes.data) {
            this.setData({
              loading: false,
              loaded: true,
              error: eventsRes.error?.message || '加载失败，请在「我的」页检查 API 地址',
            });
            return;
          }
          const eventsByDate: Record<string, CalendarEventSummary[]> = this.groupEventsByDate(
            eventsRes.data.items,
            timezone,
            range.from,
            range.to,
          );
          const eventCounts = Object.keys(eventsByDate).reduce<Record<string, number>>(
            (acc, iso) => {
              acc[iso] = eventsByDate[iso].length;
              return acc;
            },
            {},
          );
          const selectedEvents: CalendarEventSummary[] = eventsByDate[selectedDate] || [];

          this.setData({
            loading: false,
            loaded: true,
            selectedDate,
            dateLabel: formatIsoDateLabel(selectedDate),
            monthLabel: formatMonthYear(selectedDate),
            weekdayLabel: formatWeekdayLong(selectedDate),
            listHeader: isTodayIsoDate(selectedDate, accountToday)
              ? '今日安排'
              : `${formatIsoDateLabel(selectedDate)}安排`,
            isToday: isTodayIsoDate(selectedDate, accountToday),
            timezone,
            notifyAvailable: notifyPrefs.notifyAvailable,
            reminderTemplateId: notifyPrefs.reminderTemplateId,
            weekDays: buildWeekStrip(selectedDate, accountToday, eventCounts),
            monthDays: buildMonthGrid(selectedDate, accountToday, eventCounts),
            events: selectedEvents.map((item: CalendarEventSummary, index: number) =>
              this.toEventView(item, index, timezone, notifyPrefs.notifyAvailable),
            ),
          });
        });
      })
      .catch(() => {
        this.setData({
          loading: false,
          loaded: true,
          error: '无法连接 API，请在「我的」页配置地址并开启「不校验合法域名」',
        });
      });
  },

  groupEventsByDate(
    items: CalendarEventSummary[],
    timezone: string,
    from: string,
    to: string,
  ): Record<string, CalendarEventSummary[]> {
    return items.reduce<Record<string, CalendarEventSummary[]>>((acc, item) => {
      const startDate = splitIsoDateTime(item.startAt, timezone).date;
      const endDate = item.endAt ? splitIsoDateTime(item.endAt, timezone).date : startDate;
      let current = startDate < from ? from : startDate;
      const last = endDate > to ? to : endDate;

      while (current <= last) {
        if (!acc[current]) {
          acc[current] = [];
        }
        acc[current].push(item);
        current = shiftIsoDate(current, 1);
      }
      return acc;
    }, {});
  },

  toEventView(
    item: CalendarEventSummary,
    index: number,
    timezone: string,
    notifyAvailable: boolean,
  ): EventView {
    const notifyUi = deriveNotifyUi({
      notifyAvailable,
      wechatNotifyRequested: item.wechatNotifyRequested,
      wechatNotifyStatus: item.wechatNotifyStatus,
      scheduleAt: item.startAt,
    });
    return withSwipeRow({
      ...item,
      timeLabel: formatEventTimeRange(item.startAt, item.endAt, timezone),
      contactNames: (item.contacts || []).map((c) => c.displayName).join('、'),
      accentColor: eventAccentColor(index),
      ...notifyUi,
    });
  },

  onSelectDay(e: { currentTarget: { dataset: { iso: string } } }) {
    const iso = e.currentTarget.dataset.iso;
    if (!iso || iso === this.data.selectedDate) return;
    this.setData({ selectedDate: iso }, () => this.loadEvents());
  },

  onChangeViewMode(e: { currentTarget: { dataset: { mode: CalendarViewMode } } }) {
    const mode = e.currentTarget.dataset.mode;
    if (!mode || mode === this.data.viewMode) return;
    this.setData({ viewMode: mode }, () => this.loadEvents());
  },

  goPreviousMonth() {
    const selectedDate = this.data.selectedDate;
    if (!selectedDate) return;
    this.setData({ selectedDate: shiftMonthIsoDate(selectedDate, -1) }, () => this.loadEvents());
  },

  goNextMonth() {
    const selectedDate = this.data.selectedDate;
    if (!selectedDate) return;
    this.setData({ selectedDate: shiftMonthIsoDate(selectedDate, 1) }, () => this.loadEvents());
  },

  goToday() {
    this.setData({ selectedDate: '' }, () => this.loadEvents());
  },

  goMine() {
    wx.switchTab({ url: '/pages/mine/mine' });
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

  onEnableNotify(e: { currentTarget: { dataset: { id: string } } }) {
    const eventId = e.currentTarget.dataset.id;
    const templateId = this.data.reminderTemplateId;
    if (!eventId || !templateId) {
      return;
    }
    enableWechatNotifyForTarget({
      targetType: 'calendar_event',
      targetId: eventId,
      templateId,
    })
      .then(({ accepted }) => {
        wx.showToast({
          title: accepted ? '已开启微信提醒' : '未授权微信提醒',
          icon: accepted ? 'success' : 'none',
        });
        if (accepted) {
          this.loadEvents();
        }
      })
      .catch(() => {
        wx.showToast({ title: '提醒授权失败', icon: 'none' });
      });
  },
});

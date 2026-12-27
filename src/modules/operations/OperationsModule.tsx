import React, { useMemo, useState } from 'react';
import {
  AlertOctagon,
  CheckSquare,
  Clock,
  DollarSign,
  Edit3,
  FileText,
  KeyRound,
  Plus,
  RefreshCw,
  RotateCcw,
  Search,
  Shield,
  Trash2,
  Users,
  Wrench,
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { ConfirmDialog } from '../../components/common/ConfirmDialog';
import { PaginationControls } from '../../components/common/PaginationControls';
import { randomId } from '../../db/crypto';
import { db, makeSyncMeta } from '../../db/dexieDb';
import { toLatinDigits } from '../../domain/format';
import { fromMinor, toMinor } from '../../domain/money';
import { ALL_PERMISSIONS, assertPermission, PERMISSIONS } from '../../domain/permissions';
import type { Asset, AttachmentRecord, Employee, Role, SalaryAdvance, TaskItem, User } from '../../domain/types';
import { getLocalizedName, useTranslation } from '../../i18n/useTranslation';
import {
  changeUserPassword,
  createUserAccount,
  deleteCustomRole,
  saveCustomRole,
  toggleUserActive,
  updateUserRole,
} from '../../services/authService';
import { addMaintenanceRecord, deleteAsset, deleteAttachment, deleteTask, saveAsset, saveAttachment, saveTask } from '../../services/backupOperationsService';
import { clearAppErrorLogs, getAppErrorLogs, type AppErrorLogEntry } from '../../services/errorLogService';
import {
  archiveOrDeleteEmployee,
  recordAttendance,
  recordSalaryOrAdvance,
  restoreEmployee,
  saveEmployee,
} from '../../services/hrService';
import { useAppStore } from '../../store/useAppStore';

export const OperationsModule: React.FC = () => {
  const { t, locale, money, num, fmtDate, fmtDateTime } = useTranslation();
  const { session, showToast } = useAppStore();

  const [tab, setTab] = useState<'employees' | 'tasks' | 'assets' | 'documents' | 'audit'>('employees');

  // New user/employee
  const [newFullName, setNewFullName] = useState('');
  const [newUsername, setNewUsername] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [newRoleId, setNewRoleId] = useState('role_cashier');
  const [newPosition, setNewPosition] = useState('Cashier');
  const [newSalaryMajor, setNewSalaryMajor] = useState('45000');

  // Employee Edit / Filter / Pagination
  const [editingEmployee, setEditingEmployee] = useState<Employee | null>(null);
  const [empSearch, setEmpSearch] = useState('');
  const [empStatusFilter, setEmpStatusFilter] = useState<'all' | Employee['status']>('active');
  const [empPage, setEmpPage] = useState(1);
  const [empPageSize, setEmpPageSize] = useState(10);

  // Payroll modal
  const [payrollEmp, setPayrollEmp] = useState<Employee | null>(null);
  const [payrollType, setPayrollType] = useState<SalaryAdvance['type']>('salary');
  const [payrollAmountMajor, setPayrollAmountMajor] = useState('');
  const [payrollRegId, setPayrollRegId] = useState('');
  const [payrollNotes, setPayrollNotes] = useState('');

  // Reset password modal
  const [pwdUser, setPwdUser] = useState<User | null>(null);
  const [pwdValue, setPwdValue] = useState('');

  // Role editor modal
  const [editingRole, setEditingRole] = useState<Partial<Role> | null>(null);

  // Task Create/Edit
  const [editingTaskId, setEditingTaskId] = useState<string | null>(null);
  const [taskTitle, setTaskTitle] = useState('');
  const [taskCategory, setTaskCategory] = useState<TaskItem['category']>('daily');
  const [taskPriority, setTaskPriority] = useState<TaskItem['priority']>('normal');
  const [taskDueDate, setTaskDueDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [taskSearch, setTaskSearch] = useState('');

  // Asset Create/Edit + maintenance modal
  const [editingAssetId, setEditingAssetId] = useState<string | null>(null);
  const [assetName, setAssetName] = useState('');
  const [assetType, setAssetType] = useState<Asset['assetType']>('refrigerator');
  const [assetSerial, setAssetSerial] = useState('');
  const [assetLocation, setAssetLocation] = useState('');
  const [assetCostMajor, setAssetCostMajor] = useState('0');
  const [maintAsset, setMaintAsset] = useState<Asset | null>(null);
  const [maintDate, setMaintDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [maintDesc, setMaintDesc] = useState('');
  const [maintCostMajor, setMaintCostMajor] = useState('0');
  const [maintTech, setMaintTech] = useState('');
  const [maintNextDue, setMaintNextDue] = useState('');

  // Audit Log search & filter & pagination
  const [auditSearch, setAuditSearch] = useState('');
  const [auditEntityFilter, setAuditEntityFilter] = useState('all');
  const [auditPage, setAuditPage] = useState(1);
  const [auditPageSize, setAuditPageSize] = useState(20);
  const [runtimeErrors, setRuntimeErrors] = useState<AppErrorLogEntry[]>(() => getAppErrorLogs());
  const isOwner = Boolean(session && (session.role.id === 'role_owner' || session.role.permissions.includes('*')));

  // Confirm dialogs
  const [confirmDeleteEmp, setConfirmDeleteEmp] = useState<Employee | null>(null);
  const [confirmDeleteRole, setConfirmDeleteRole] = useState<Role | null>(null);
  const [confirmDeleteTask, setConfirmDeleteTask] = useState<TaskItem | null>(null);
  const [confirmDeleteAsset, setConfirmDeleteAsset] = useState<Asset | null>(null);
  const [confirmDeleteAttachment, setConfirmDeleteAttachment] = useState<AttachmentRecord | null>(null);
  const [confirmBusy, setConfirmBusy] = useState(false);

  const employees = useLiveQuery(() => db.employees.toArray(), []) || [];
  const roles = useLiveQuery(() => db.roles.toArray(), []) || [];
  const users = useLiveQuery(() => db.users.toArray(), []) || [];
  const attendance = useLiveQuery(() => db.attendance.orderBy('date').reverse().toArray(), []) || [];
  const salaryAdvances = useLiveQuery(() => db.salaryAdvances.orderBy('date').reverse().limit(40).toArray(), []) || [];
  const registers = useLiveQuery(() => db.cashRegisters.filter((r) => r.isActive).toArray(), []) || [];
  const tasks = useLiveQuery(() => db.tasks.orderBy('dueDate').toArray(), []) || [];
  const assets = useLiveQuery(() => db.assets.toArray(), []) || [];
  const maintenanceRecords = useLiveQuery(() => db.maintenanceRecords.orderBy('maintenanceDate').reverse().limit(40).toArray(), []) || [];
  const attachments = useLiveQuery(() => db.attachments.orderBy('createdAt').reverse().toArray(), []) || [];
  const auditLogs = useLiveQuery(() => db.auditLogs.orderBy('createdAt').reverse().toArray(), []) || [];

  const todayStr = new Date().toISOString().slice(0, 10);
  const empMap = useMemo(() => new Map(employees.map((e) => [e.id, e])), [employees]);
  const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

  const filteredEmployees = useMemo(() => {
    const q = empSearch.trim().toLowerCase();
    return employees.filter((e) => {
      if (empStatusFilter !== 'all' && e.status !== empStatusFilter) return false;
      if (!q) return true;
      return e.fullName.toLowerCase().includes(q) || e.position.toLowerCase().includes(q) || e.phone.toLowerCase().includes(q);
    });
  }, [employees, empSearch, empStatusFilter]);

  const pagedEmployees = useMemo(() => {
    const start = (empPage - 1) * empPageSize;
    return filteredEmployees.slice(start, start + empPageSize);
  }, [filteredEmployees, empPage, empPageSize]);

  const filteredTasks = useMemo(() => {
    const q = taskSearch.trim().toLowerCase();
    return tasks.filter((tk) => !q || tk.title.toLowerCase().includes(q) || tk.category.toLowerCase().includes(q));
  }, [tasks, taskSearch]);

  const auditEntities = useMemo(() => {
    const set = new Set<string>();
    for (const l of auditLogs) set.add(l.entity);
    return Array.from(set).sort();
  }, [auditLogs]);

  const filteredAuditLogs = useMemo(() => {
    const q = auditSearch.trim().toLowerCase();
    return auditLogs.filter((l) => {
      if (auditEntityFilter !== 'all' && l.entity !== auditEntityFilter) return false;
      if (!q) return true;
      return (
        l.username.toLowerCase().includes(q) ||
        l.action.toLowerCase().includes(q) ||
        l.entity.toLowerCase().includes(q) ||
        (l.reason || '').toLowerCase().includes(q)
      );
    });
  }, [auditLogs, auditSearch, auditEntityFilter]);

  const pagedAuditLogs = useMemo(() => {
    const start = (auditPage - 1) * auditPageSize;
    return filteredAuditLogs.slice(start, start + auditPageSize);
  }, [filteredAuditLogs, auditPage, auditPageSize]);

  const handleCreateEmployeeUser = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!session) return;
    try {
      assertPermission(session.user, session.role, PERMISSIONS.EMPLOYEES_MANAGE);
      const empId = randomId('emp');
      const user = await createUserAccount(session, {
        username: newUsername,
        fullName: newFullName,
        password: newPassword,
        roleId: newRoleId,
        employeeId: empId,
      });
      await db.employees.add({
        ...makeSyncMeta(),
        id: empId,
        fullName: newFullName,
        phone: '',
        address: '',
        position: newPosition,
        startDate: new Date().toISOString().slice(0, 10),
        salaryMinor: toMinor(parseFloat(newSalaryMajor || '0') || 0),
        status: 'active',
        notes: '',
        userId: user.id,
      });
      setNewFullName('');
      setNewUsername('');
      setNewPassword('');
      showToast('success', t('save'));
    } catch (err) {
      showToast('error', (err as Error).message);
    }
  };

  const handleUploadAttachment = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !session) return;
    if (file.size > 5 * 1024 * 1024) {
      showToast(
        'error',
        locale === 'ar'
          ? 'حجم الملف يتجاوز الحد الأقصى المسموح (5 ميغابايت)'
          : locale === 'fr'
            ? 'Le fichier dépasse la taille maximale (5 Mo)'
            : 'File exceeds the 5 MB size limit'
      );
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await saveAttachment(session, {
          title: file.name,
          category: 'supplier_invoice' as AttachmentRecord['category'],
          mimeType: file.type || 'application/octet-stream',
          sizeBytes: file.size,
          dataUrl: String(reader.result || ''),
        });
        showToast('success', file.name);
      } catch (err) {
        showToast('error', (err as Error).message);
      }
    };
    reader.onerror = () => {
      showToast('error', locale === 'ar' ? 'تعذر قراءة الملف' : 'Failed to read file');
    };
    reader.readAsDataURL(file);
  };

  const executeDeleteEmp = async () => {
    if (!session || !confirmDeleteEmp) return;
    setConfirmBusy(true);
    try {
      const res = await archiveOrDeleteEmployee(session, confirmDeleteEmp.id);
      showToast('success', res === 'archived' ? t('archive') : t('delete'));
      setConfirmDeleteEmp(null);
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const executeDeleteRole = async () => {
    if (!session || !confirmDeleteRole) return;
    setConfirmBusy(true);
    try {
      await deleteCustomRole(session, confirmDeleteRole.id);
      showToast('success', t('delete'));
      setConfirmDeleteRole(null);
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const executeDeleteTask = async () => {
    if (!session || !confirmDeleteTask) return;
    setConfirmBusy(true);
    try {
      await deleteTask(session, confirmDeleteTask.id);
      if (editingTaskId === confirmDeleteTask.id) {
        setEditingTaskId(null);
        setTaskTitle('');
      }
      showToast('success', t('delete'));
      setConfirmDeleteTask(null);
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const executeDeleteAsset = async () => {
    if (!session || !confirmDeleteAsset) return;
    setConfirmBusy(true);
    try {
      await deleteAsset(session, confirmDeleteAsset.id);
      if (editingAssetId === confirmDeleteAsset.id) {
        setEditingAssetId(null);
        setAssetName('');
      }
      showToast('success', t('delete'));
      setConfirmDeleteAsset(null);
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const executeDeleteAttachment = async () => {
    if (!session || !confirmDeleteAttachment) return;
    setConfirmBusy(true);
    try {
      await deleteAttachment(session, confirmDeleteAttachment.id);
      showToast('success', t('delete'));
      setConfirmDeleteAttachment(null);
    } catch (err) {
      showToast('error', (err as Error).message);
    } finally {
      setConfirmBusy(false);
    }
  };

  const empTabLabel = locale === 'ar' ? 'الموظفون والصلاحيات' : locale === 'fr' ? 'Employés & Rôles' : 'Employees & Roles';
  const tasksTabLabel = locale === 'ar' ? 'المهام والتنبيهات' : locale === 'fr' ? 'Tâches' : 'Tasks';
  const assetsTabLabel = locale === 'ar' ? 'المعدات والصيانة' : locale === 'fr' ? 'Équipements' : 'Assets & Maint.';
  const docsTabLabel = locale === 'ar' ? 'مركز الوثائق' : locale === 'fr' ? 'Documents' : 'Documents';
  const auditTabLabel = locale === 'ar' ? 'سجل التدقيق الأمني' : locale === 'fr' ? 'Journal d’audit' : 'Audit Logs';

  const onLeaveLabel = locale === 'ar' ? 'في إجازة' : locale === 'fr' ? 'En congé' : 'On Leave';
  const attendanceStatusLabel = (st: string) => {
    if (st === 'present') return locale === 'ar' ? 'حاضر' : locale === 'fr' ? 'Présent' : 'Present';
    if (st === 'late') return locale === 'ar' ? 'متأخر' : locale === 'fr' ? 'En retard' : 'Late';
    return st;
  };
  const payrollTypeLabel = (pt: SalaryAdvance['type']) => {
    const map: Record<SalaryAdvance['type'], string> = {
      salary: t('salary'),
      advance: locale === 'ar' ? 'تسبيق' : locale === 'fr' ? 'Avance' : 'Advance',
      bonus: locale === 'ar' ? 'مكافأة' : locale === 'fr' ? 'Prime' : 'Bonus',
      deduction: locale === 'ar' ? 'خصم' : locale === 'fr' ? 'Déduction' : 'Deduction',
    };
    return map[pt] || pt;
  };
  const taskCategoryLabel = (cat: TaskItem['category']) => {
    const map: Record<TaskItem['category'], string> = {
      daily: locale === 'ar' ? 'يومية' : locale === 'fr' ? 'Quotidienne' : 'Daily',
      weekly: locale === 'ar' ? 'أسبوعية' : locale === 'fr' ? 'Hebdomadaire' : 'Weekly',
      purchase: locale === 'ar' ? 'المشتريات' : locale === 'fr' ? 'Achats' : 'Purchasing',
      supplier: locale === 'ar' ? 'الموردون' : locale === 'fr' ? 'Fournisseurs' : 'Suppliers',
      debt: locale === 'ar' ? 'تحصيل الديون' : locale === 'fr' ? 'Créances' : 'Debt Collection',
      expiry: locale === 'ar' ? 'مراقبة الصلاحية' : locale === 'fr' ? 'Péremption' : 'Expiry Watch',
      maintenance: locale === 'ar' ? 'الصيانة' : locale === 'fr' ? 'Maintenance' : 'Maintenance',
      journal: locale === 'ar' ? 'ملاحظات يومية' : locale === 'fr' ? 'Journal' : 'Journal',
    };
    return map[cat] || cat;
  };
  const taskPriorityLabel = (pr: TaskItem['priority']) => {
    const map: Record<TaskItem['priority'], string> = {
      low: locale === 'ar' ? 'منخفضة' : locale === 'fr' ? 'Basse' : 'Low',
      normal: locale === 'ar' ? 'عادية' : locale === 'fr' ? 'Normale' : 'Normal',
      high: locale === 'ar' ? 'عالية' : locale === 'fr' ? 'Haute' : 'High',
      urgent: locale === 'ar' ? 'عاجلة' : locale === 'fr' ? 'Urgente' : 'Urgent',
    };
    return map[pr] || pr;
  };
  const assetTypeLabel = (at: Asset['assetType']) => {
    const map: Record<Asset['assetType'], string> = {
      refrigerator: locale === 'ar' ? 'ثلاجة تبريد' : locale === 'fr' ? 'Réfrigérateur' : 'Refrigerator',
      freezer: locale === 'ar' ? 'مجمدة' : locale === 'fr' ? 'Congélateur' : 'Freezer',
      printer: locale === 'ar' ? 'طابعة' : locale === 'fr' ? 'Imprimante' : 'Printer',
      scanner: locale === 'ar' ? 'ماسح باركود' : locale === 'fr' ? 'Scanner' : 'Scanner',
      scale: locale === 'ar' ? 'ميزان إلكتروني' : locale === 'fr' ? 'Balance' : 'Scale',
      computer: locale === 'ar' ? 'حاسوب / كاشير' : locale === 'fr' ? 'Ordinateur / Caisse' : 'Computer',
      cash_drawer: locale === 'ar' ? 'درج نقود' : locale === 'fr' ? 'Tiroir-caisse' : 'Cash Drawer',
      shelf: locale === 'ar' ? 'رف عرض' : locale === 'fr' ? 'Rayonnage' : 'Shelf',
      camera: locale === 'ar' ? 'كاميرا مراقبة' : locale === 'fr' ? 'Caméra' : 'Camera',
      other: locale === 'ar' ? 'أخرى' : locale === 'fr' ? 'Autre' : 'Other',
    };
    return map[at] || at;
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 dark:bg-slate-800 p-1 rounded-xl w-fit">
        {(
          [
            ['employees', empTabLabel, Users],
            ['tasks', tasksTabLabel, CheckSquare],
            ['assets', assetsTabLabel, Wrench],
            ['documents', docsTabLabel, FileText],
            ['audit', auditTabLabel, Shield],
          ] as const
        ).map(([k, label, Icon]) => (
          <button
            key={k}
            type="button"
            onClick={() => setTab(k)}
            className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold whitespace-nowrap ${
              tab === k ? 'bg-white dark:bg-slate-900 shadow-sm text-theme-primary' : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            <Icon className="w-3.5 h-3.5" />
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* TAB 1: EMPLOYEES, ATTENDANCE, PAYROLL & ROLES */}
      {tab === 'employees' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <form
            onSubmit={handleCreateEmployeeUser}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-xs h-fit"
          >
            <h3 className="text-sm font-bold">{t('addEmployee')}</h3>
            <input
              type="text"
              required
              placeholder={t('fullName')}
              value={newFullName}
              onChange={(e) => setNewFullName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <input
              type="text"
              required
              placeholder={t('username')}
              value={newUsername}
              onChange={(e) => setNewUsername(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="password"
              required
              minLength={4}
              placeholder={t('password')}
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <select
              value={newRoleId}
              onChange={(e) => setNewRoleId(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              {roles.map((r) => (
                <option key={r.id} value={r.id}>
                  {getLocalizedName(r, locale)}
                </option>
              ))}
            </select>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={newPosition}
                onChange={(e) => setNewPosition(e.target.value)}
                placeholder={t('position')}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2"
              />
              <input
                type="number"
                value={newSalaryMajor}
                onChange={(e) => setNewSalaryMajor(e.target.value)}
                placeholder={t('salary')}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono-tabular"
              />
            </div>
            <button type="submit" className="w-full rounded-lg btn-theme-primary py-2 font-semibold text-white">
              {t('save')}
            </button>
          </form>

          <div className="lg:col-span-2 space-y-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-bold">{t('attendancePayroll')}</h3>
                <div className="flex gap-2">
                  <div className="relative w-48">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2 start-2.5" />
                    <input
                      type="text"
                      value={empSearch}
                      onChange={(e) => {
                        setEmpSearch(e.target.value);
                        setEmpPage(1);
                      }}
                      placeholder={`${t('search')}...`}
                      className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-8 pe-2.5 py-1 text-xs"
                    />
                  </div>
                  <select
                    value={empStatusFilter}
                    onChange={(e) => {
                      setEmpStatusFilter(e.target.value as 'all' | Employee['status']);
                      setEmpPage(1);
                    }}
                    className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2 py-1 text-xs"
                  >
                    <option value="active">{t('active')}</option>
                    <option value="on_leave">{onLeaveLabel}</option>
                    <option value="terminated">{t('archived')}</option>
                    <option value="all">{t('allStatuses')}</option>
                  </select>
                </div>
              </div>

              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-2 text-start">{t('fullName')}</th>
                      <th className="py-2 text-start">{t('username')}</th>
                      <th className="py-2 text-start">{t('attendancePayroll')}</th>
                      <th className="py-2 text-end">{t('salary')}</th>
                      <th className="py-2 text-end">{t('actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pagedEmployees.length === 0 ? (
                      <tr>
                        <td colSpan={5} className="py-8 text-center text-slate-400">
                          {t('noData')}
                        </td>
                      </tr>
                    ) : (
                      pagedEmployees.map((emp) => {
                        const usr = users.find((u) => u.id === emp.userId);
                        const todayAtt = attendance.find((a) => a.employeeId === emp.id && a.date === todayStr);
                        return (
                          <tr key={emp.id} className="border-b border-slate-100 dark:border-slate-800/60">
                            <td className="py-2">
                              <div className="font-semibold">{emp.fullName}</div>
                              <div className="text-[11px] text-slate-500">
                                {emp.position} · <span className="font-mono-tabular">{toLatinDigits(emp.phone)}</span>
                              </div>
                            </td>
                            <td className="py-2 space-y-1">
                              {usr ? (
                                <div className="flex flex-wrap items-center gap-1.5">
                                  <span className="font-mono-tabular text-slate-600 dark:text-slate-300">{usr.username}</span>
                                  <select
                                    value={usr.roleId}
                                    onChange={async (e) => {
                                      if (!session) return;
                                      try {
                                        await updateUserRole(session, usr.id, e.target.value);
                                        showToast('success', t('save'));
                                      } catch (err) {
                                        showToast('error', (err as Error).message);
                                      }
                                    }}
                                    className="rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-1.5 py-0.5 text-[11px]"
                                  >
                                    {roles.map((r) => (
                                      <option key={r.id} value={r.id}>
                                        {getLocalizedName(r, locale)}
                                      </option>
                                    ))}
                                  </select>
                                </div>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="py-2 font-mono-tabular text-[11px]">
                              {todayAtt ? (
                                <div>
                                  <span className="text-emerald-700 dark:text-emerald-400">{attendanceStatusLabel(todayAtt.status)}</span>{' '}
                                  <span>({toLatinDigits(todayAtt.checkIn.slice(11, 16))})</span>
                                  {todayAtt.checkOut && <span> → {toLatinDigits(todayAtt.checkOut.slice(11, 16))}</span>}
                                </div>
                              ) : (
                                <span className="text-slate-400">—</span>
                              )}
                            </td>
                            <td className="py-2 text-end font-mono-tabular">{money(emp.salaryMinor)}</td>
                            <td className="py-2 text-end whitespace-nowrap space-x-1 rtl:space-x-reverse">
                              <button
                                type="button"
                                onClick={() => setEditingEmployee(emp)}
                                className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2 py-0.5 text-[11px] font-semibold"
                                title={t('edit')}
                              >
                                <Edit3 className="w-3 h-3" />
                              </button>
                              {!todayAtt && emp.status === 'active' && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    if (!session) return;
                                    try {
                                      await recordAttendance(session, { employeeId: emp.id, action: 'check_in' });
                                      showToast('success', t('checkIn'));
                                    } catch (err) {
                                      showToast('error', (err as Error).message);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-emerald-300 dark:border-emerald-800 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400"
                                >
                                  <Clock className="w-3 h-3" />
                                  <span>{t('checkIn')}</span>
                                </button>
                              )}
                              {todayAtt && !todayAtt.checkOut && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    if (!session) return;
                                    try {
                                      await recordAttendance(session, { employeeId: emp.id, action: 'check_out' });
                                      showToast('success', t('checkOut'));
                                    } catch (err) {
                                      showToast('error', (err as Error).message);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-amber-300 dark:border-amber-800 px-2 py-0.5 text-[11px] font-semibold text-amber-700 dark:text-amber-400"
                                >
                                  <Clock className="w-3 h-3" />
                                  <span>{t('checkOut')}</span>
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => {
                                  setPayrollEmp(emp);
                                  setPayrollType('salary');
                                  setPayrollAmountMajor(String(Math.round(emp.salaryMinor / 100)));
                                  setPayrollRegId(registers[0]?.id || '');
                                  setPayrollNotes('');
                                }}
                                className="inline-flex items-center gap-1 rounded border border-theme-primary px-2 py-0.5 text-[11px] font-semibold text-theme-primary"
                              >
                                <DollarSign className="w-3 h-3" />
                              </button>
                              {usr && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setPwdUser(usr);
                                      setPwdValue('');
                                    }}
                                    className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2 py-0.5 text-[11px]"
                                    title={t('password')}
                                  >
                                    <KeyRound className="w-3 h-3" />
                                  </button>
                                  <button
                                    type="button"
                                    onClick={async () => {
                                      if (!session) return;
                                      try {
                                        await toggleUserActive(session, usr.id, !usr.isActive);
                                        showToast('success', t('save'));
                                      } catch (err) {
                                        showToast('error', (err as Error).message);
                                      }
                                    }}
                                    className={`rounded border px-2 py-0.5 text-[11px] font-semibold ${
                                      usr.isActive ? 'border-amber-300 text-amber-700' : 'border-emerald-300 text-emerald-700'
                                    }`}
                                  >
                                    {usr.isActive ? t('archive') : t('active')}
                                  </button>
                                </>
                              )}
                              {emp.status === 'terminated' && session && (
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await restoreEmployee(session, emp.id);
                                      showToast('success', locale === 'ar' ? 'تمت استعادة الموظف' : 'Employee restored');
                                    } catch (err) {
                                      showToast('error', (err as Error).message);
                                    }
                                  }}
                                  className="inline-flex items-center gap-1 rounded border border-emerald-300 dark:border-emerald-800 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 dark:text-emerald-400"
                                  title={locale === 'ar' ? 'استعادة' : 'Restore'}
                                >
                                  <RotateCcw className="w-3 h-3" />
                                </button>
                              )}
                              {emp.userId !== session?.user.id && (
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteEmp(emp)}
                                  className="inline-flex items-center gap-1 rounded border border-red-300 px-2 py-0.5 text-[11px] font-semibold text-red-600"
                                  title={t('delete')}
                                >
                                  <Trash2 className="w-3 h-3" />
                                </button>
                              )}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <PaginationControls
                page={empPage}
                pageSize={empPageSize}
                totalItems={filteredEmployees.length}
                onPageChange={setEmpPage}
                onPageSizeChange={setEmpPageSize}
              />
            </div>

            {salaryAdvances.length > 0 && (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto">
                <h3 className="text-sm font-bold mb-2">{t('disburseSalary')}</h3>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-1.5 text-start">{t('date')}</th>
                      <th className="py-1.5 text-start">{t('fullName')}</th>
                      <th className="py-1.5 text-start">{t('category')}</th>
                      <th className="py-1.5 text-start">{t('notes')}</th>
                      <th className="py-1.5 text-end">{t('amount')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {salaryAdvances.map((sa) => (
                      <tr key={sa.id} className="border-b border-slate-100 dark:border-slate-800/60">
                        <td className="py-1.5 font-mono-tabular text-slate-500">{fmtDate(sa.date)}</td>
                        <td className="py-1.5 font-semibold">{empMap.get(sa.employeeId)?.fullName || sa.employeeId}</td>
                        <td className="py-1.5">{payrollTypeLabel(sa.type)}</td>
                        <td className="py-1.5 text-slate-500">{sa.notes}</td>
                        <td className="py-1.5 text-end font-mono-tabular font-semibold">{money(sa.amountMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold">
                  {t('allRoles')} (<span className="font-mono-tabular">{num(ALL_PERMISSIONS.length)}</span>)
                </h3>
                <button
                  type="button"
                  onClick={() =>
                    setEditingRole({
                      id: randomId('role'),
                      name: '',
                      nameAr: '',
                      nameFr: '',
                      permissions: [PERMISSIONS.POS_SELL],
                      isSystem: false,
                    })
                  }
                  className="inline-flex items-center gap-1 rounded-lg btn-theme-primary px-3 py-1.5 text-xs font-semibold text-white"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>{t('addRole')}</span>
                </button>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                {roles.map((r) => (
                  <div key={r.id} className="border border-slate-200 dark:border-slate-800 rounded-lg p-3 flex items-center justify-between">
                    <div>
                      <div className="font-bold">{getLocalizedName(r, locale)}</div>
                      <div className="text-[11px] text-slate-500 font-mono-tabular mt-1">
                        {r.permissions.includes('*')
                          ? locale === 'ar'
                            ? 'صلاحية كاملة (*)'
                            : locale === 'fr'
                              ? 'Accès complet (*)'
                              : 'Full Access (*)'
                          : `${num(r.permissions.length)} ${locale === 'ar' ? 'صلاحية' : locale === 'fr' ? 'permissions' : 'permissions'}`}
                      </div>
                    </div>
                    {!r.permissions.includes('*') && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingRole(r)}
                          className="text-theme-primary font-semibold hover:underline"
                        >
                          {t('edit')}
                        </button>
                        {!r.isSystem && (
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteRole(r)}
                            className="text-red-600 font-semibold hover:underline"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: TASKS */}
      {tab === 'tasks' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session || !taskTitle.trim()) return;
              try {
                await saveTask(session, {
                  id: editingTaskId || undefined,
                  title: taskTitle,
                  category: taskCategory,
                  priority: taskPriority,
                  dueDate: taskDueDate,
                });
                setEditingTaskId(null);
                setTaskTitle('');
                setTaskCategory('daily');
                setTaskPriority('normal');
                setTaskDueDate(new Date().toISOString().slice(0, 10));
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-xs h-fit"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">{editingTaskId ? t('edit') : t('addTask')}</h3>
              {editingTaskId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingTaskId(null);
                    setTaskTitle('');
                    setTaskCategory('daily');
                    setTaskPriority('normal');
                    setTaskDueDate(new Date().toISOString().slice(0, 10));
                  }}
                  className="text-slate-500 hover:underline"
                >
                  {t('cancel')}
                </button>
              )}
            </div>
            <input
              type="text"
              required
              placeholder={t('description')}
              value={taskTitle}
              onChange={(e) => setTaskTitle(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <select
              value={taskCategory}
              onChange={(e) => setTaskCategory(e.target.value as TaskItem['category'])}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              <option value="daily">{taskCategoryLabel('daily')}</option>
              <option value="purchase">{taskCategoryLabel('purchase')}</option>
              <option value="debt">{taskCategoryLabel('debt')}</option>
              <option value="expiry">{taskCategoryLabel('expiry')}</option>
              <option value="maintenance">{taskCategoryLabel('maintenance')}</option>
            </select>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={taskPriority}
                onChange={(e) => setTaskPriority(e.target.value as TaskItem['priority'])}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              >
                <option value="low">{taskPriorityLabel('low')}</option>
                <option value="normal">{taskPriorityLabel('normal')}</option>
                <option value="high">{taskPriorityLabel('high')}</option>
                <option value="urgent">{taskPriorityLabel('urgent')}</option>
              </select>
              <input
                type="date"
                value={taskDueDate}
                onChange={(e) => setTaskDueDate(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-2 font-mono-tabular"
              />
            </div>
            <button type="submit" className="w-full rounded-lg btn-theme-primary py-2 font-semibold text-white">
              {t('save')}
            </button>
          </form>

          <div className="lg:col-span-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
            <div className="relative w-64">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2.5 start-3" />
              <input
                type="text"
                value={taskSearch}
                onChange={(e) => setTaskSearch(e.target.value)}
                placeholder={`${t('search')}...`}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-8 pe-3 py-1.5 text-xs"
              />
            </div>
            {filteredTasks.length === 0 ? (
              <p className="py-8 text-center text-xs text-slate-400">{t('noData')}</p>
            ) : (
              filteredTasks.map((tk) => (
                <div key={tk.id} className="flex items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 py-2.5 text-xs">
                  <div>
                    <div className={`font-semibold ${tk.status === 'done' ? 'line-through text-slate-400' : ''}`}>
                      {tk.title}
                    </div>
                    <div className="text-[11px] text-slate-500 font-mono-tabular">
                      {taskCategoryLabel(tk.category)} · {taskPriorityLabel(tk.priority)} · {fmtDate(tk.dueDate)}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingTaskId(tk.id);
                        setTaskTitle(tk.title);
                        setTaskCategory(tk.category);
                        setTaskPriority(tk.priority);
                        setTaskDueDate(tk.dueDate);
                      }}
                      className="text-theme-primary font-semibold hover:underline"
                    >
                      {t('edit')}
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        if (!session) return;
                        try {
                          await saveTask(session, { ...tk, status: tk.status === 'done' ? 'pending' : 'done' });
                          showToast('success', t('save'));
                        } catch (err) {
                          showToast('error', (err as Error).message);
                        }
                      }}
                      className={`px-3 py-1 rounded border text-[11px] font-semibold ${
                        tk.status === 'done' ? 'border-emerald-300 text-emerald-700' : 'border-slate-300 dark:border-slate-700'
                      }`}
                    >
                      {tk.status === 'done'
                        ? locale === 'ar'
                          ? 'مكتملة'
                          : locale === 'fr'
                            ? 'Terminée'
                            : 'Done'
                        : locale === 'ar'
                          ? 'إتمام'
                          : locale === 'fr'
                            ? 'Terminer'
                            : 'Complete'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteTask(tk)}
                      className="text-red-600 hover:underline"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* TAB 3: ASSETS & MAINTENANCE */}
      {tab === 'assets' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session || !assetName.trim()) return;
              try {
                await saveAsset(session, {
                  id: editingAssetId || undefined,
                  name: assetName,
                  assetType,
                  serialNumber: assetSerial,
                  location: assetLocation,
                  purchaseCostMinor: toMinor(parseFloat(assetCostMajor || '0') || 0),
                });
                setEditingAssetId(null);
                setAssetName('');
                setAssetSerial('');
                setAssetLocation('');
                setAssetCostMajor('0');
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3 text-xs h-fit"
          >
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold">{editingAssetId ? t('edit') : t('addAsset')}</h3>
              {editingAssetId && (
                <button
                  type="button"
                  onClick={() => {
                    setEditingAssetId(null);
                    setAssetName('');
                    setAssetType('refrigerator');
                    setAssetSerial('');
                    setAssetLocation('');
                    setAssetCostMajor('0');
                  }}
                  className="text-slate-500 hover:underline"
                >
                  {t('cancel')}
                </button>
              )}
            </div>
            <input
              type="text"
              required
              placeholder={t('fullName')}
              value={assetName}
              onChange={(e) => setAssetName(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <select
              value={assetType}
              onChange={(e) => setAssetType(e.target.value as Asset['assetType'])}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              <option value="refrigerator">{assetTypeLabel('refrigerator')}</option>
              <option value="freezer">{assetTypeLabel('freezer')}</option>
              <option value="printer">{assetTypeLabel('printer')}</option>
              <option value="scanner">{assetTypeLabel('scanner')}</option>
              <option value="scale">{assetTypeLabel('scale')}</option>
              <option value="computer">{assetTypeLabel('computer')}</option>
              <option value="camera">{assetTypeLabel('camera')}</option>
            </select>
            <input
              type="text"
              placeholder={t('code')}
              value={assetSerial}
              onChange={(e) => setAssetSerial(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              placeholder={t('location')}
              value={assetLocation}
              onChange={(e) => setAssetLocation(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <input
              type="number"
              placeholder={t('cost')}
              value={assetCostMajor}
              onChange={(e) => setAssetCostMajor(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <button type="submit" className="w-full rounded-lg btn-theme-primary py-2 font-semibold text-white">
              {t('save')}
            </button>
          </form>

          <div className="lg:col-span-2 space-y-4">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                    <th className="py-2 text-start">{assetsTabLabel}</th>
                    <th className="py-2 text-start">{t('code')}</th>
                    <th className="py-2 text-start">{t('location')}</th>
                    <th className="py-2 text-end">{t('cost')}</th>
                    <th className="py-2 text-start">{t('date')}</th>
                    <th className="py-2 text-end">{t('actions')}</th>
                  </tr>
                </thead>
                <tbody>
                  {assets.map((a) => (
                    <tr key={a.id} className="border-b border-slate-100 dark:border-slate-800/60">
                      <td className="py-2 font-semibold">{a.name}</td>
                      <td className="py-2 font-mono-tabular">{toLatinDigits(a.serialNumber) || '—'}</td>
                      <td className="py-2">{a.location || '—'}</td>
                      <td className="py-2 text-end font-mono-tabular">{money(a.purchaseCostMinor)}</td>
                      <td className="py-2 font-mono-tabular">{fmtDate(a.nextMaintenanceDate)}</td>
                      <td className="py-2 text-end space-x-2 rtl:space-x-reverse whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => {
                            setEditingAssetId(a.id);
                            setAssetName(a.name);
                            setAssetType(a.assetType);
                            setAssetSerial(a.serialNumber);
                            setAssetLocation(a.location);
                            setAssetCostMajor(String(fromMinor(a.purchaseCostMinor)));
                          }}
                          className="text-theme-primary font-semibold hover:underline"
                        >
                          {t('edit')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            setMaintAsset(a);
                            setMaintDate(new Date().toISOString().slice(0, 10));
                            setMaintDesc('');
                            setMaintCostMajor('0');
                            setMaintTech('');
                            setMaintNextDue('');
                          }}
                          className="inline-flex items-center gap-1 text-amber-600 font-semibold hover:underline"
                        >
                          <Wrench className="w-3 h-3" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteAsset(a)}
                          className="text-red-600 hover:underline"
                        >
                          <Trash2 className="w-3.5 h-3.5 inline" />
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {maintenanceRecords.length > 0 && (
              <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 overflow-x-auto">
                <h3 className="text-sm font-bold mb-2">
                  {locale === 'ar' ? 'سجل الصيانة' : locale === 'fr' ? 'Journal de maintenance' : 'Maintenance Log'}
                </h3>
                <table className="w-full text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                      <th className="py-1.5 text-start">{t('date')}</th>
                      <th className="py-1.5 text-start">{assetsTabLabel}</th>
                      <th className="py-1.5 text-start">{t('description')}</th>
                      <th className="py-1.5 text-end">{t('cost')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {maintenanceRecords.map((mr) => (
                      <tr key={mr.id} className="border-b border-slate-100 dark:border-slate-800/60">
                        <td className="py-1.5 font-mono-tabular text-slate-500">{fmtDate(mr.maintenanceDate)}</td>
                        <td className="py-1.5 font-semibold">{assetMap.get(mr.assetId)?.name || mr.assetId}</td>
                        <td className="py-1.5">{mr.description}</td>
                        <td className="py-1.5 text-end font-mono-tabular font-semibold">{money(mr.costMinor)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* TAB 4: DOCUMENTS */}
      {tab === 'documents' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4 text-xs">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-bold">{docsTabLabel}</h3>
            <label className="rounded-lg btn-theme-primary px-3.5 py-2 font-semibold text-white cursor-pointer">
              {locale === 'ar' ? '+ رفع وثيقة (5 MB كحد أقصى)' : locale === 'fr' ? '+ Importer (5 Mo max)' : '+ Upload (5 MB max)'}
              <input type="file" accept=".png,.jpg,.jpeg,.webp,.pdf,.csv,.txt" className="hidden" onChange={handleUploadAttachment} />
            </label>
          </div>
          {attachments.length === 0 ? (
            <p className="text-slate-500 py-8 text-center">{t('noData')}</p>
          ) : (
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              {attachments.map((att) => (
                <div key={att.id} className="border border-slate-200 dark:border-slate-800 rounded-lg p-3 space-y-1.5">
                  <div className="font-semibold truncate">{att.title}</div>
                  <div className="text-slate-500 font-mono-tabular">
                    {num(Math.round(att.sizeBytes / 1024))} KB · {fmtDate(att.createdAt)}
                  </div>
                  <div className="flex items-center justify-between pt-1">
                    <a href={att.dataUrl} download={att.title} className="text-theme-primary font-semibold hover:underline inline-block">
                      {locale === 'ar' ? 'تنزيل' : locale === 'fr' ? 'Télécharger' : 'Download'}
                    </a>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteAttachment(att)}
                      className="inline-flex items-center gap-1 text-red-600 font-semibold hover:underline"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>{t('delete')}</span>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 5: IMMUTABLE AUDIT LOGS */}
      {tab === 'audit' && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-bold">{auditTabLabel}</h3>
            <div className="flex gap-2">
              <div className="relative w-56">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute top-2 start-2.5" />
                <input
                  type="text"
                  value={auditSearch}
                  onChange={(e) => {
                    setAuditSearch(e.target.value);
                    setAuditPage(1);
                  }}
                  placeholder={`${t('search')}...`}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 ps-8 pe-3 py-1.5 text-xs"
                />
              </div>
              <select
                value={auditEntityFilter}
                onChange={(e) => {
                  setAuditEntityFilter(e.target.value);
                  setAuditPage(1);
                }}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-2.5 py-1.5 text-xs"
              >
                <option value="all">{t('allTypes')}</option>
                {auditEntities.map((ent) => (
                  <option key={ent} value={ent}>
                    {ent}
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-slate-500">
                  <th className="py-2 text-start">{t('date')}</th>
                  <th className="py-2 text-start">{t('username')}</th>
                  <th className="py-2 text-start">{t('actions')}</th>
                  <th className="py-2 text-start">{t('reference')}</th>
                  <th className="py-2 text-start">{t('notes')}</th>
                </tr>
              </thead>
              <tbody>
                {pagedAuditLogs.length === 0 ? (
                  <tr>
                    <td colSpan={5} className="py-8 text-center text-slate-400">
                      {t('noData')}
                    </td>
                  </tr>
                ) : (
                  pagedAuditLogs.map((log) => (
                    <tr key={log.id} className="border-b border-slate-100 dark:border-slate-800/60">
                      <td className="py-2 font-mono-tabular text-slate-500">{fmtDateTime(log.createdAt)}</td>
                      <td className="py-2 font-mono-tabular font-semibold">{log.username}</td>
                      <td className="py-2 font-mono-tabular text-theme-primary">{log.action}</td>
                      <td className="py-2 font-mono-tabular">
                        {log.entity} ({toLatinDigits(log.entityId)})
                      </td>
                      <td className="py-2 text-slate-500 max-w-md truncate">{log.reason || log.newValue || '—'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>

          <PaginationControls
            page={auditPage}
            pageSize={auditPageSize}
            totalItems={filteredAuditLogs.length}
            onPageChange={setAuditPage}
            onPageSizeChange={setAuditPageSize}
          />

          {isOwner && (
            <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-bold flex items-center gap-1.5 text-red-700 dark:text-red-400">
                  <AlertOctagon className="w-4 h-4" />
                  <span>
                    {locale === 'ar'
                      ? 'سجل أخطاء النظام التفصيلي (للمالك فقط)'
                      : 'Owner Runtime Error Diagnostics (Owner Only)'}{' '}
                    ({num(runtimeErrors.length)})
                  </span>
                </h4>
                <div className="flex items-center gap-2 text-xs">
                  <button
                    type="button"
                    onClick={() => setRuntimeErrors(getAppErrorLogs())}
                    className="inline-flex items-center gap-1 rounded border border-slate-300 dark:border-slate-700 px-2.5 py-1 font-semibold hover:bg-slate-50 dark:hover:bg-slate-800"
                  >
                    <RefreshCw className="w-3 h-3" />
                    <span>{locale === 'ar' ? 'تحديث' : 'Refresh'}</span>
                  </button>
                  {runtimeErrors.length > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        clearAppErrorLogs();
                        setRuntimeErrors([]);
                        showToast('info', locale === 'ar' ? 'تم مسح سجل الأخطاء' : 'Error logs cleared');
                      }}
                      className="rounded border border-red-300 dark:border-red-800 px-2.5 py-1 font-semibold text-red-600 hover:bg-red-50 dark:hover:bg-red-950/30"
                    >
                      {locale === 'ar' ? 'مسح السجل' : 'Clear Logs'}
                    </button>
                  )}
                </div>
              </div>
              {runtimeErrors.length === 0 ? (
                <p className="text-xs text-slate-400 py-2">
                  {locale === 'ar' ? 'لا توجد أخطاء برمجية مسجلة.' : 'No runtime errors recorded.'}
                </p>
              ) : (
                <div className="space-y-2 max-h-64 overflow-y-auto text-xs">
                  {runtimeErrors.map((err) => (
                    <div
                      key={err.id}
                      className="rounded-lg border border-red-200 dark:border-red-900/50 bg-red-50/50 dark:bg-red-950/20 p-2.5 space-y-1"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono-tabular font-bold text-red-800 dark:text-red-300">{err.source}</span>
                        <span className="font-mono-tabular text-[11px] text-slate-500">{fmtDateTime(err.timestamp)}</span>
                      </div>
                      <div className="font-semibold text-slate-800 dark:text-slate-200">{err.message}</div>
                      {err.detail && (
                        <pre className="text-[10px] font-mono-tabular text-slate-500 overflow-x-auto whitespace-pre-wrap">
                          {err.detail}
                        </pre>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* EDIT EMPLOYEE MODAL */}
      {editingEmployee && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await saveEmployee(session, editingEmployee);
                setEditingEmployee(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-md rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{t('edit')}: {editingEmployee.fullName}</h3>
            <input
              type="text"
              required
              placeholder={t('fullName')}
              value={editingEmployee.fullName}
              onChange={(e) => setEditingEmployee({ ...editingEmployee, fullName: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                placeholder={t('phone')}
                value={editingEmployee.phone}
                onChange={(e) => setEditingEmployee({ ...editingEmployee, phone: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
              <input
                type="text"
                required
                placeholder={t('position')}
                value={editingEmployee.position}
                onChange={(e) => setEditingEmployee({ ...editingEmployee, position: e.target.value })}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block font-semibold mb-1">{t('salary')}</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  value={fromMinor(editingEmployee.salaryMinor)}
                  onChange={(e) =>
                    setEditingEmployee({ ...editingEmployee, salaryMinor: toMinor(parseFloat(e.target.value || '0') || 0) })
                  }
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1">{t('status')}</label>
                <select
                  value={editingEmployee.status}
                  onChange={(e) => setEditingEmployee({ ...editingEmployee, status: e.target.value as Employee['status'] })}
                  className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
                >
                  <option value="active">{t('active')}</option>
                  <option value="on_leave">{onLeaveLabel}</option>
                  <option value="terminated">{t('archived')}</option>
                </select>
              </div>
            </div>
            <input
              type="text"
              placeholder={t('address')}
              value={editingEmployee.address}
              onChange={(e) => setEditingEmployee({ ...editingEmployee, address: e.target.value })}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setEditingEmployee(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* PAYROLL DISBURSEMENT MODAL */}
      {payrollEmp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await recordSalaryOrAdvance(session, {
                  employeeId: payrollEmp.id,
                  amountMinor: toMinor(parseFloat(payrollAmountMajor || '0') || 0),
                  type: payrollType,
                  cashRegisterId: payrollType === 'deduction' ? undefined : (payrollRegId || registers[0]?.id || undefined),
                  notes: payrollNotes,
                });
                setPayrollEmp(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{t('disburseSalary')}: {payrollEmp.fullName}</h3>
            <select
              value={payrollType}
              onChange={(e) => setPayrollType(e.target.value as SalaryAdvance['type'])}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            >
              <option value="salary">{payrollTypeLabel('salary')}</option>
              <option value="advance">{payrollTypeLabel('advance')}</option>
              <option value="bonus">{payrollTypeLabel('bonus')}</option>
              <option value="deduction">{payrollTypeLabel('deduction')}</option>
            </select>
            <input
              type="number"
              step="0.01"
              min="0.01"
              required
              placeholder={t('amount')}
              value={payrollAmountMajor}
              onChange={(e) => setPayrollAmountMajor(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            {payrollType !== 'deduction' && registers.length > 0 && (
              <select
                value={payrollRegId}
                onChange={(e) => setPayrollRegId(e.target.value)}
                className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              >
                {registers.map((r) => (
                  <option key={r.id} value={r.id}>
                    {getLocalizedName(r, locale)} ({money(r.currentBalanceMinor)})
                  </option>
                ))}
              </select>
            )}
            <input
              type="text"
              placeholder={t('notes')}
              value={payrollNotes}
              onChange={(e) => setPayrollNotes(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('confirm')}
              </button>
              <button type="button" onClick={() => setPayrollEmp(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* RESET USER PASSWORD MODAL */}
      {pwdUser && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await changeUserPassword(session, pwdUser.id, pwdValue);
                setPwdUser(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{t('password')}: {pwdUser.username}</h3>
            <input
              type="password"
              minLength={4}
              required
              placeholder={t('password')}
              value={pwdValue}
              onChange={(e) => setPwdValue(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setPwdUser(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* CUSTOM ROLE EDITOR MODAL */}
      {editingRole && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await saveCustomRole(session, {
                  id: editingRole.id || randomId('role'),
                  name: editingRole.name || editingRole.nameAr || 'Custom Role',
                  nameAr: editingRole.nameAr || editingRole.name || 'دور مخصص',
                  nameFr: editingRole.nameFr || editingRole.name || 'Rôle personnalisé',
                  permissions: editingRole.permissions || [],
                  isSystem: Boolean(editingRole.isSystem),
                });
                setEditingRole(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-lg rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs max-h-[85vh] overflow-y-auto"
          >
            <h3 className="text-sm font-bold">{t('addRole')}</h3>
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                required
                placeholder={t('nameAr')}
                value={editingRole.nameAr || ''}
                onChange={(e) => setEditingRole({ ...editingRole, nameAr: e.target.value })}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
              <input
                type="text"
                required
                placeholder={t('nameEn')}
                value={editingRole.name || ''}
                onChange={(e) => setEditingRole({ ...editingRole, name: e.target.value, nameFr: e.target.value })}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
              />
            </div>
            <div className="grid grid-cols-2 gap-1.5 max-h-60 overflow-y-auto border border-slate-200 dark:border-slate-800 rounded-lg p-3">
              {ALL_PERMISSIONS.map((perm) => {
                const checked = (editingRole.permissions || []).includes(perm);
                return (
                  <label key={perm} className="inline-flex items-center gap-2 font-mono-tabular text-[11px]">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={(e) => {
                        const prev = editingRole.permissions || [];
                        const next = e.target.checked ? [...prev, perm] : prev.filter((p) => p !== perm);
                        setEditingRole({ ...editingRole, permissions: next });
                      }}
                    />
                    <span>{perm}</span>
                  </label>
                );
              })}
            </div>
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setEditingRole(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* LOG ASSET MAINTENANCE MODAL */}
      {maintAsset && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (!session) return;
              try {
                await addMaintenanceRecord(session, {
                  assetId: maintAsset.id,
                  maintenanceDate: maintDate,
                  description: maintDesc,
                  costMinor: toMinor(parseFloat(maintCostMajor || '0') || 0),
                  technician: maintTech,
                  nextDueDate: maintNextDue || undefined,
                });
                setMaintAsset(null);
                showToast('success', t('save'));
              } catch (err) {
                showToast('error', (err as Error).message);
              }
            }}
            className="w-full max-w-sm rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 p-5 space-y-3 text-xs"
          >
            <h3 className="text-sm font-bold">{maintAsset.name}</h3>
            <input
              type="date"
              required
              value={maintDate}
              onChange={(e) => setMaintDate(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
            />
            <input
              type="text"
              required
              placeholder={t('description')}
              value={maintDesc}
              onChange={(e) => setMaintDesc(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <input
              type="text"
              required
              placeholder={t('supplier')}
              value={maintTech}
              onChange={(e) => setMaintTech(e.target.value)}
              className="w-full rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="number"
                step="0.01"
                placeholder={t('cost')}
                value={maintCostMajor}
                onChange={(e) => setMaintCostMajor(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
              <input
                type="date"
                value={maintNextDue}
                onChange={(e) => setMaintNextDue(e.target.value)}
                className="rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3 py-2 font-mono-tabular"
              />
            </div>
            <div className="flex gap-2">
              <button type="submit" className="flex-1 rounded-lg btn-theme-primary py-2 font-semibold text-white">
                {t('save')}
              </button>
              <button type="button" onClick={() => setMaintAsset(null)} className="rounded-lg border px-4 py-2">
                {t('cancel')}
              </button>
            </div>
          </form>
        </div>
      )}

      <ConfirmDialog
        open={Boolean(confirmDeleteEmp)}
        title={t('confirmDeleteTitle')}
        message={t('confirmDeleteEmployee')}
        variant="danger"
        busy={confirmBusy}
        onConfirm={executeDeleteEmp}
        onCancel={() => setConfirmDeleteEmp(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteRole)}
        title={t('confirmDeleteTitle')}
        message={t('confirmDeleteRole')}
        variant="danger"
        busy={confirmBusy}
        onConfirm={executeDeleteRole}
        onCancel={() => setConfirmDeleteRole(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteTask)}
        title={t('confirmDeleteTitle')}
        message={t('confirmDeleteTask')}
        variant="danger"
        busy={confirmBusy}
        onConfirm={executeDeleteTask}
        onCancel={() => setConfirmDeleteTask(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteAsset)}
        title={t('confirmDeleteTitle')}
        message={t('confirmDeleteAsset')}
        variant="danger"
        busy={confirmBusy}
        onConfirm={executeDeleteAsset}
        onCancel={() => setConfirmDeleteAsset(null)}
      />

      <ConfirmDialog
        open={Boolean(confirmDeleteAttachment)}
        title={t('confirmDeleteTitle')}
        message={
          locale === 'ar'
            ? 'هل أنت متأكد من حذف هذه الوثيقة نهائياً؟'
            : locale === 'fr'
              ? 'Supprimer définitivement ce document ?'
              : 'Are you sure you want to permanently delete this document?'
        }
        variant="danger"
        busy={confirmBusy}
        onConfirm={executeDeleteAttachment}
        onCancel={() => setConfirmDeleteAttachment(null)}
      />
    </div>
  );
};

import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  X, Upload, Search, Trash2, AlertCircle,
  Filter, Cloud, Calendar, ChevronDown, ChevronUp, Clock, User,
  Building, Briefcase, Truck, CheckSquare, FileText, ShieldCheck,
  Plus, CheckCircle2, Ban, Loader2, Archive, Layers
} from 'lucide-react';
import { doc, getDoc, setDoc, deleteDoc } from 'firebase/firestore';

const ADMIN_EMAILS = ['268@school.admin'];
const CHUNK_SIZE = 250;
const PAGE_RENDER_SIZE = 80;

const STATUS_LABELS = {
  P1_ACCOUNTING: { label: '第一輪：會計室審核中', phase: 1 },
  P1_RETURNED: { label: '第二輪：已領回 (待核銷)', phase: 2 },
  P2_COMBINED: { label: '第二輪：收到發票送經辦核銷', phase: 2 },
  COMPLETED: { label: '第三輪：已結案', phase: 3 },
  VOIDED: { label: '已作廢', phase: 4 }
};

const isoToMinguo = (isoDateStr) => {
  if (!isoDateStr) return '-';
  const parts = String(isoDateStr).split('-');
  if (parts.length !== 3) return isoDateStr;
  const year = parseInt(parts[0], 10);
  if (isNaN(year)) return isoDateStr;
  return `${year > 1911 ? year - 1911 : year}-${parts[1]}/${parts[2]}`;
};

const formatMinguoDateTime = (rawVal) => {
  if (!rawVal) return '-';
  let date = null;
  if (typeof rawVal?.toDate === 'function') {
    date = rawVal.toDate();
  } else if (typeof rawVal?.seconds === 'number') {
    date = new Date(rawVal.seconds * 1000);
  } else {
    date = new Date(rawVal);
  }
  if (!date || isNaN(date.getTime())) return '-';

  const y = date.getFullYear() - 1911;
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${y}/${m}/${d} ${hh}:${mm}`;
};

const guessMonthLabelFromFilename = (filename) => {
  const matchWest = filename.match(/(20\d{2})[-年](\d{1,2})/);
  if (matchWest) {
    const rocYear = parseInt(matchWest[1], 10) - 1911;
    const month = String(matchWest[2]).padStart(2, '0');
    return `${rocYear}年${month}月`;
  }
  const matchRoc = filename.match(/(1\d{2})[-年](\d{1,2})/);
  if (matchRoc) {
    const month = String(matchRoc[2]).padStart(2, '0');
    return `${matchRoc[1]}年${month}月`;
  }
  const now = new Date();
  return `${now.getFullYear() - 1911}年${String(now.getMonth() + 1).padStart(2, '0')}月`;
};

const splitArrayIntoChunks = (array, size) => {
  const chunks = [];
  for (let i = 0; i < array.length; i += size) {
    chunks.push(array.slice(i, i + size));
  }
  return chunks;
};

export default function CsvViewerModal({ isOpen, onClose, db, appId, user }) {
  const isAdmin = Boolean(user?.email && ADMIN_EMAILS.includes(user.email));
  const formsCacheRef = useRef({});

  const [archiveIndex, setArchiveIndex] = useState([]);
  const [selectedArchiveId, setSelectedArchiveId] = useState('');
  const [currentForms, setCurrentForms] = useState([]);

  const [loadingIndex, setLoadingIndex] = useState(false);
  const [loadingMonthData, setLoadingMonthData] = useState(false);

  const [isUploadPanelOpen, setIsUploadPanelOpen] = useState(false);
  const [uploadMonthLabel, setUploadMonthLabel] = useState('');
  const [pendingUpload, setPendingUpload] = useState(null);
  const [uploadProgressText, setUploadProgressText] = useState('');
  const [isSavingCloud, setIsSavingCloud] = useState(false);

  const [deleteTarget, setDeleteTarget] = useState(null);
  const [isDeleting, setIsDeleting] = useState(false);
  const [bannerMsg, setBannerMsg] = useState(null);

  const [searchTerm, setSearchTerm] = useState('');
  const [selectedUnit, setSelectedUnit] = useState('');
  const [selectedApplicant, setSelectedApplicant] = useState('');
  const [expandedFormId, setExpandedFormId] = useState(null);
  const [visibleCount, setVisibleCount] = useState(PAGE_RENDER_SIZE);

  const showNotice = (text, type = 'success') => {
    setBannerMsg({ text, type });
    setTimeout(() => {
      setBannerMsg(prev => (prev?.text === text ? null : prev));
    }, 4500);
  };

  const fetchArchiveIndex = async () => {
    if (!db || !appId || !user) return;

    setLoadingIndex(true);
    try {
      const indexRef = doc(db, 'artifacts', appId, 'public', 'data', 'school_archives', '_index');
      const indexSnap = await getDoc(indexRef);

      if (indexSnap.exists()) {
        const list = Array.isArray(indexSnap.data()?.items) ? indexSnap.data().items : [];
        list.sort((a, b) => String(b.monthLabel || '').localeCompare(String(a.monthLabel || '')));
        setArchiveIndex(list);

        if (list.length > 0) {
          setSelectedArchiveId(prev => (list.some(item => item.id === prev) ? prev : list[0].id));
        } else {
          setSelectedArchiveId('');
          setCurrentForms([]);
        }
      } else {
        setArchiveIndex([]);
        setSelectedArchiveId('');
        setCurrentForms([]);
      }
    } catch (err) {
      console.error('Fetch archive index error:', err);
      showNotice('讀取雲端月份目錄失敗，請確認網路連線。', 'danger');
    } finally {
      setLoadingIndex(false);
    }
  };

  useEffect(() => {
    if (isOpen) {
      fetchArchiveIndex();
    } else {
      setIsUploadPanelOpen(false);
      setPendingUpload(null);
      setDeleteTarget(null);
      setBannerMsg(null);
    }
  }, [isOpen, db, appId, user]);

  useEffect(() => {
    if (!isOpen) return;
    if (!selectedArchiveId) {
      setCurrentForms([]);
      return;
    }

    setSearchTerm('');
    setSelectedUnit('');
    setSelectedApplicant('');
    setExpandedFormId(null);
    setVisibleCount(PAGE_RENDER_SIZE);

    if (formsCacheRef.current[selectedArchiveId]) {
      setCurrentForms(formsCacheRef.current[selectedArchiveId]);
      return;
    }

    if (!db || !appId) return;

    const targetMeta = archiveIndex.find(a => a.id === selectedArchiveId);
    if (!targetMeta) return;

    let isCancelled = false;
    const loadMonthChunks = async () => {
      setLoadingMonthData(true);
      try {
        const chunkCount = targetMeta.chunkCount || 1;
        const chunkPromises = [];

        for (let i = 0; i < chunkCount; i++) {
          const chunkDocId = `${selectedArchiveId}__chunk_${i}`;
          chunkPromises.push(
            getDoc(doc(db, 'artifacts', appId, 'public', 'data', 'school_archives', chunkDocId))
          );
        }

        const chunkSnaps = await Promise.all(chunkPromises);
        let mergedForms = [];

        chunkSnaps.forEach(snap => {
          if (snap.exists()) {
            const rawPayload = snap.data()?.payload;
            if (typeof rawPayload === 'string') {
              const parsed = JSON.parse(rawPayload);
              if (Array.isArray(parsed)) {
                mergedForms = mergedForms.concat(parsed);
              }
            } else if (Array.isArray(snap.data()?.forms)) {
              mergedForms = mergedForms.concat(snap.data().forms);
            }
          }
        });

        if (!isCancelled) {
          formsCacheRef.current[selectedArchiveId] = mergedForms;
          setCurrentForms(mergedForms);
        }
      } catch (err) {
        console.error('Load archive chunks error:', err);
        if (!isCancelled) {
          showNotice('讀取該月份內容失敗，請稍後再試。', 'danger');
        }
      } finally {
        if (!isCancelled) {
          setLoadingMonthData(false);
        }
      }
    };

    loadMonthChunks();
    return () => {
      isCancelled = true;
    };
  }, [isOpen, selectedArchiveId, archiveIndex, db, appId]);

  useEffect(() => {
    setVisibleCount(PAGE_RENDER_SIZE);
  }, [searchTerm, selectedUnit, selectedApplicant]);

  const currentArchiveMeta = useMemo(
    () => archiveIndex.find(a => a.id === selectedArchiveId) || null,
    [archiveIndex, selectedArchiveId]
  );

  const filterOptions = useMemo(() => {
    const units = new Set();
    const apps = new Set();
    currentForms.forEach(f => {
      if (f.unit) units.add(f.unit);
      if (!selectedUnit || f.unit === selectedUnit) {
        if (f.applicant) apps.add(f.applicant);
      }
    });
    return {
      units: Array.from(units).sort(),
      applicants: Array.from(apps).sort()
    };
  }, [currentForms, selectedUnit]);

  const filteredForms = useMemo(() => {
    const s = searchTerm.trim().toLowerCase();
    const sNum = s.replace(/,/g, '');

    return currentForms.filter(form => {
      if (selectedUnit && form.unit !== selectedUnit) return false;
      if (selectedApplicant && form.applicant !== selectedApplicant) return false;
      if (s) {
        const inBasic =
          form.serialId?.toLowerCase().includes(s) ||
          form.subject?.toLowerCase().includes(s) ||
          form.unit?.toLowerCase().includes(s) ||
          form.applicant?.toLowerCase().includes(s) ||
          form.vendor?.toLowerCase().includes(s) ||
          form.subsidy?.toLowerCase().includes(s) ||
          form.receiverName?.toLowerCase().includes(s) ||
          form.globalRemark?.toLowerCase().includes(s) ||
          String(form.totalPrice ?? '').includes(sNum);
        const inItems = (form.items || []).some(it => it.subject?.toLowerCase().includes(s));
        if (!inBasic && !inItems) return false;
      }
      return true;
    });
  }, [currentForms, selectedUnit, selectedApplicant, searchTerm]);

  const currentTotalAmount = useMemo(() => {
    return filteredForms.reduce((sum, form) => {
      if (form.status === 'VOIDED') return sum;
      return sum + (parseFloat(form.totalPrice) || 0);
    }, 0);
  }, [filteredForms]);

  const visibleForms = useMemo(
    () => filteredForms.slice(0, visibleCount),
    [filteredForms, visibleCount]
  );

  const handleSelectJsonFile = (e) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (!file.name.toLowerCase().endsWith('.json')) {
      showNotice('請選擇系統結案匯出的 .json 備份檔案！', 'danger');
      e.target.value = '';
      return;
    }

    const reader = new FileReader();
    reader.onload = (event) => {
      try {
        const parsed = JSON.parse(event.target.result);
        if (!Array.isArray(parsed) || parsed.length === 0) {
          showNotice('JSON 檔案內容格式不正確，或裡面沒有任何申請單資料。', 'danger');
          return;
        }

        const sortedForms = [...parsed].sort((a, b) =>
          String(b.serialId || '').localeCompare(String(a.serialId || ''))
        );
        const chunks = splitArrayIntoChunks(sortedForms, CHUNK_SIZE);
        const guessedLabel = guessMonthLabelFromFilename(file.name);

        setUploadMonthLabel(prev => prev.trim() || guessedLabel);
        setPendingUpload({
          fileName: file.name,
          forms: sortedForms,
          recordCount: sortedForms.length,
          chunkCount: chunks.length
        });
      } catch (err) {
        console.error('JSON parse error:', err);
        showNotice('無法解析此 JSON 檔案，請確認是否為系統匯出的原始備份檔。', 'danger');
      }
    };
    reader.readAsText(file, 'utf-8');
    e.target.value = '';
  };

  const handleConfirmUploadToCloud = async () => {
    if (!isAdmin || !pendingUpload || !db || !appId) return;
    const cleanLabel = uploadMonthLabel.trim();
    if (!cleanLabel) {
      showNotice('請輸入要顯示在下拉選單的月份名稱（例如：115年08月）。', 'danger');
      return;
    }

    const archiveId = cleanLabel.replace(/[\/\\?#.\s]+/g, '_');
    const chunks = splitArrayIntoChunks(pendingUpload.forms, CHUNK_SIZE);

    const newMetaItem = {
      id: archiveId,
      monthLabel: cleanLabel,
      fileName: pendingUpload.fileName,
      recordCount: pendingUpload.recordCount,
      chunkCount: chunks.length,
      uploadedBy: '268',
      uploadedAt: new Date().toISOString()
    };

    setIsSavingCloud(true);
    try {
      const existingMeta = archiveIndex.find(a => a.id === archiveId);
      if (existingMeta && existingMeta.chunkCount > chunks.length) {
        for (let i = chunks.length; i < existingMeta.chunkCount; i++) {
          await deleteDoc(
            doc(db, 'artifacts', appId, 'public', 'data', 'school_archives', `${archiveId}__chunk_${i}`)
          );
        }
      }

      for (let i = 0; i < chunks.length; i++) {
        setUploadProgressText(`正在上傳區塊 (${i + 1}/${chunks.length})...`);
        const chunkDocRef = doc(
          db, 'artifacts', appId, 'public', 'data', 'school_archives', `${archiveId}__chunk_${i}`
        );
        await setDoc(chunkDocRef, {
          archiveId,
          chunkIndex: i,
          payload: JSON.stringify(chunks[i]),
          updatedAt: new Date().toISOString()
        });
      }

      setUploadProgressText('正在更新月份目錄...');
      const nextIndexList = [
        newMetaItem,
        ...archiveIndex.filter(a => a.id !== archiveId)
      ].sort((a, b) => String(b.monthLabel || '').localeCompare(String(a.monthLabel || '')));

      await setDoc(
        doc(db, 'artifacts', appId, 'public', 'data', 'school_archives', '_index'),
        { items: nextIndexList, updatedAt: new Date().toISOString() }
      );

      formsCacheRef.current[archiveId] = pendingUpload.forms;
      setArchiveIndex(nextIndexList);
      setSelectedArchiveId(archiveId);
      setCurrentForms(pendingUpload.forms);

      setPendingUpload(null);
      setUploadMonthLabel('');
      setUploadProgressText('');
      setIsUploadPanelOpen(false);
      showNotice(`已成功發佈「${cleanLabel}」（共 ${newMetaItem.recordCount} 張申請單）！`, 'success');
    } catch (err) {
      console.error('Upload archive error:', err);
      showNotice('上傳至雲端失敗，請檢查網路連線或權限設定。', 'danger');
    } finally {
      setIsSavingCloud(false);
      setUploadProgressText('');
    }
  };

  const handleConfirmDeleteArchive = async () => {
    if (!isAdmin || !deleteTarget || isDeleting || !db || !appId) return;
    setIsDeleting(true);

    try {
      const targetId = deleteTarget.id;
      const chunkCount = deleteTarget.chunkCount || 1;
      const remainingList = archiveIndex.filter(a => a.id !== targetId);

      for (let i = 0; i < chunkCount; i++) {
        await deleteDoc(
          doc(db, 'artifacts', appId, 'public', 'data', 'school_archives', `${targetId}__chunk_${i}`)
        );
      }
      await setDoc(
        doc(db, 'artifacts', appId, 'public', 'data', 'school_archives', '_index'),
        { items: remainingList, updatedAt: new Date().toISOString() }
      );

      delete formsCacheRef.current[targetId];
      setArchiveIndex(remainingList);

      if (selectedArchiveId === targetId) {
        setSelectedArchiveId(remainingList[0]?.id || '');
      }

      showNotice(`已從雲端移除「${deleteTarget.monthLabel}」歷史資料。`, 'success');
      setDeleteTarget(null);
    } catch (err) {
      console.error('Delete archive error:', err);
      showNotice('刪除失敗，請稍後再試。', 'danger');
    } finally {
      setIsDeleting(false);
    }
  };

  if (!isOpen) return null;

  return (
    <div className="fixed inset-0 z-[1500] p-3 md:p-4 bg-black/60 backdrop-blur-sm animate-in fade-in duration-200 flex flex-col items-center justify-center font-sans text-slate-800">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-[96vw] flex flex-col h-[92vh] overflow-hidden border border-slate-200 relative">
        <div className="px-4 py-3.5 md:px-6 md:py-4 border-b border-slate-200 flex flex-wrap justify-between items-center gap-3 bg-slate-50 shrink-0">
          <div className="flex items-center gap-3">
            <div className="p-2.5 bg-indigo-600 text-white rounded-xl shadow-sm">
              <Archive size={22} />
            </div>
            <div>
              <div className="flex items-center gap-2 flex-wrap">
                <h3 className="text-lg md:text-xl font-bold text-slate-800">歷史結案雲端查詢區</h3>
                {isAdmin ? (
                  <span className="text-xs px-2.5 py-0.5 rounded-full bg-blue-100 text-blue-700 font-bold border border-blue-200 flex items-center gap-1">
                    <ShieldCheck size={12} /> 管理員權限
                  </span>
                ) : (
                  <span className="text-xs px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-600 font-medium border border-slate-200">
                    唯讀查閱模式
                  </span>
                )}
              </div>
              <p className="text-xs md:text-sm text-slate-500 mt-0.5">
                選擇月份即可查閱已封存的申請單明細、金額與簽核歷程
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {isAdmin && (
              <button
                onClick={() => setIsUploadPanelOpen(prev => !prev)}
                className={`flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-bold transition-all shadow-sm border ${
                  isUploadPanelOpen
                    ? 'bg-slate-800 text-white border-slate-800'
                    : 'bg-blue-600 text-white border-blue-600 hover:bg-blue-700'
                }`}
              >
                <Plus size={16} />
                {isUploadPanelOpen ? '收起上傳區' : '上傳結案 JSON 檔'}
              </button>
            )}

            <button
              onClick={onClose}
              className="p-2 hover:bg-slate-200 rounded-full transition-colors"
              title="關閉視窗"
            >
              <X size={24} className="text-slate-500" />
            </button>
          </div>
        </div>

        {bannerMsg && (
          <div className={`px-6 py-2.5 text-sm font-bold flex items-center justify-between shrink-0 border-b ${
            bannerMsg.type === 'danger'
              ? 'bg-red-50 text-red-700 border-red-200'
              : 'bg-emerald-50 text-emerald-700 border-emerald-200'
          }`}>
            <span className="flex items-center gap-2">
              {bannerMsg.type === 'danger' ? <AlertCircle size={16} /> : <CheckCircle2 size={16} />}
              {bannerMsg.text}
            </span>
            <button onClick={() => setBannerMsg(null)} className="opacity-60 hover:opacity-100">
              <X size={16} />
            </button>
          </div>
        )}

        {isAdmin && isUploadPanelOpen && (
          <div className="p-4 md:p-5 bg-blue-50/70 border-b border-blue-200 shrink-0 animate-in slide-in-from-top-2 duration-200">
            <div className="max-w-5xl mx-auto flex flex-col lg:flex-row items-stretch lg:items-end gap-4">
              <div className="flex-1">
                <label className="block text-xs font-bold text-blue-900 mb-1.5">
                  步驟 1：選擇結案匯出的系統備份檔 (.json)
                </label>
                <label className="flex items-center justify-between gap-3 px-4 py-2.5 bg-white border-2 border-dashed border-blue-300 hover:border-blue-500 rounded-xl cursor-pointer transition-colors">
                  <div className="flex items-center gap-2.5 truncate">
                    <Upload size={18} className="text-blue-600 shrink-0" />
                    {pendingUpload ? (
                      <span className="text-sm font-bold text-slate-800 truncate">
                        已載入：{pendingUpload.fileName}（共 {pendingUpload.recordCount.toLocaleString()} 張單據）
                      </span>
                    ) : (
                      <span className="text-sm text-slate-500">點擊選取電腦中的 .json 結案備份檔...</span>
                    )}
                  </div>
                  <span className="text-xs font-bold text-blue-600 bg-blue-50 px-2.5 py-1 rounded-lg shrink-0">選擇檔案</span>
                  <input type="file" accept=".json" className="hidden" onChange={handleSelectJsonFile} />
                </label>
              </div>

              <div className="w-full lg:w-56">
                <label className="block text-xs font-bold text-blue-900 mb-1.5">
                  步驟 2：選單顯示月份名稱
                </label>
                <input
                  type="text"
                  value={uploadMonthLabel}
                  onChange={e => setUploadMonthLabel(e.target.value)}
                  placeholder="例如：115年08月"
                  className="w-full px-3.5 py-2.5 bg-white border border-blue-200 rounded-xl text-sm font-bold text-slate-800 focus:ring-2 focus:ring-blue-500 outline-none"
                />
              </div>

              <div className="flex gap-2">
                <button
                  onClick={handleConfirmUploadToCloud}
                  disabled={!pendingUpload || isSavingCloud}
                  className="flex-1 lg:flex-none px-5 py-2.5 bg-blue-600 text-white font-bold rounded-xl hover:bg-blue-700 disabled:opacity-40 disabled:cursor-not-allowed flex items-center justify-center gap-2 text-sm shadow-sm transition-all whitespace-nowrap"
                >
                  {isSavingCloud ? (
                    <>
                      <Loader2 size={16} className="animate-spin" />
                      {uploadProgressText || '上傳中...'}
                    </>
                  ) : (
                    <>
                      <Cloud size={16} /> 發佈至雲端選單
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        <div className="px-4 py-3 md:px-6 bg-slate-50/90 border-b border-slate-200 flex flex-col xl:flex-row justify-between items-stretch xl:items-center gap-3 shrink-0">
          {loadingIndex ? (
            <div className="flex items-center gap-2 text-sm text-slate-500 py-1 font-medium">
              <Loader2 size={16} className="animate-spin text-indigo-600" /> 正在讀取雲端月份目錄...
            </div>
          ) : archiveIndex.length === 0 ? (
            <div className="text-sm text-slate-400 py-1">
              目前雲端尚無歷史結案資料{isAdmin ? '，請點擊右上角「上傳結案 JSON 檔」新增' : ''}
            </div>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2.5">
                <div className="relative min-w-[230px] flex-1 sm:flex-none">
                  <Calendar size={16} className="pointer-events-none absolute left-3.5 top-1/2 -translate-y-1/2 text-indigo-600" />
                  <select
                    value={selectedArchiveId}
                    onChange={e => setSelectedArchiveId(e.target.value)}
                    className="w-full appearance-none bg-indigo-50/80 hover:bg-indigo-100/70 border-2 border-indigo-200 text-indigo-950 py-2 pl-10 pr-9 rounded-xl text-sm font-bold focus:ring-2 focus:ring-indigo-500 outline-none cursor-pointer transition-colors shadow-sm"
                  >
                    {archiveIndex.map(arch => (
                      <option key={arch.id} value={arch.id}>
                        {arch.monthLabel}（{arch.recordCount} 筆）
                      </option>
                    ))}
                  </select>
                  <ChevronDown size={16} className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-indigo-600" />
                </div>

                {currentArchiveMeta && (
                  <div className="text-sm font-bold text-slate-600 bg-white px-3.5 py-2 rounded-xl border border-slate-200 shadow-sm whitespace-nowrap">
                    符合：<span className="text-indigo-600 font-mono">{filteredForms.length.toLocaleString()}</span> / {currentForms.length.toLocaleString()} 張
                    <span className="mx-2 text-slate-300">|</span>
                    有效總額：<span className="text-emerald-700 font-mono">${currentTotalAmount.toLocaleString()}</span>
                  </div>
                )}
              </div>

              {currentArchiveMeta && (
                <div className="flex flex-wrap items-center gap-2 justify-end">
                  {filterOptions.units.length > 0 && (
                    <div className="relative">
                      <select
                        value={selectedUnit}
                        onChange={e => { setSelectedUnit(e.target.value); setSelectedApplicant(''); }}
                        className="appearance-none bg-white border border-slate-300 text-slate-700 py-2 pl-3 pr-8 rounded-lg text-sm font-medium focus:ring-2 focus:ring-indigo-500 outline-none cursor-pointer"
                      >
                        <option value="">全部單位</option>
                        {filterOptions.units.map(u => <option key={u} value={u}>{u}</option>)}
                      </select>
                      <Filter size={13} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                    </div>
                  )}

                  {filterOptions.applicants.length > 0 && (
                    <div className="relative">
                      <select
                        value={selectedApplicant}
                        onChange={e => setSelectedApplicant(e.target.value)}
                        className="appearance-none bg-white border border-slate-300 text-slate-700 py-2 pl-3 pr-8 rounded-lg text-sm font-medium focus:ring-2 focus:ring-indigo-500 outline-none cursor-pointer"
                      >
                        <option value="">全部申請人</option>
                        {filterOptions.applicants.map(a => <option key={a} value={a}>{a}</option>)}
                      </select>
                      <User size={13} className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
                    </div>
                  )}

                  <div className="relative flex-1 sm:flex-none sm:w-60">
                    <Search size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                    <input
                      type="text"
                      value={searchTerm}
                      onChange={e => setSearchTerm(e.target.value)}
                      placeholder="搜尋單號、品項、計畫、金額..."
                      className="w-full pl-9 pr-8 py-2 bg-white border border-slate-300 rounded-lg text-sm focus:ring-2 focus:ring-indigo-500 outline-none"
                    />
                    {searchTerm && (
                      <button
                        onClick={() => setSearchTerm('')}
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
                      >
                        <X size={14} />
                      </button>
                    )}
                  </div>

                  {isAdmin && (
                    <button
                      onClick={() => setDeleteTarget(currentArchiveMeta)}
                      className="flex items-center gap-1.5 px-3 py-2 text-red-600 bg-red-50 hover:bg-red-100 border border-red-200 rounded-lg text-sm font-bold transition-colors whitespace-nowrap"
                      title="從雲端刪除此月份封存檔"
                    >
                      <Trash2 size={15} /> 刪除此月份
                    </button>
                  )}
                </div>
              )}
            </>
          )}
        </div>

        <div className="flex-1 overflow-auto bg-slate-100/60">
          {!currentArchiveMeta ? (
            <div className="h-full flex flex-col items-center justify-center p-8 text-slate-400">
              <Archive size={52} className="mb-3 opacity-25" />
              <p className="text-lg font-bold text-slate-500">尚未選擇或上傳任何歷史結案月份</p>
              {isAdmin && (
                <p className="text-sm text-slate-400 mt-1">請點擊右上角「上傳結案 JSON 檔」將結案備份放上雲端供同事查詢</p>
              )}
            </div>
          ) : loadingMonthData ? (
            <div className="h-full flex flex-col items-center justify-center p-12 text-slate-400">
              <Loader2 size={38} className="animate-spin text-indigo-500 mb-3" />
              <p className="font-bold text-slate-600">正在載入「{currentArchiveMeta.monthLabel}」封存單據...</p>
            </div>
          ) : filteredForms.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-slate-400 p-12">
              <AlertCircle size={40} className="mb-2 opacity-30" />
              <p>在此月份中找不到符合篩選條件的申請單</p>
            </div>
          ) : (
            <div className="p-4 md:p-6 max-w-6xl mx-auto space-y-3">
              {visibleForms.map((form, index) => {
                const uniqueKey = form.id || `${form.serialId}_${index}`;
                const isExpanded = expandedFormId === uniqueKey;
                const isVoided = form.status === 'VOIDED';
                const statusInfo = STATUS_LABELS[form.status] || { label: form.status || '已結案', phase: 3 };

                return (
                  <div
                    key={uniqueKey}
                    className={`bg-white rounded-2xl border shadow-sm transition-all overflow-hidden ${
                      isExpanded ? 'border-indigo-400 ring-2 ring-indigo-100' : 'border-slate-200 hover:border-indigo-300'
                    } ${isVoided ? 'opacity-70' : ''}`}
                  >
                    <div
                      onClick={() => setExpandedFormId(isExpanded ? null : uniqueKey)}
                      className={`p-4 cursor-pointer flex flex-col md:flex-row md:items-center justify-between gap-4 ${
                        form.isUrgent && !isVoided ? 'bg-red-50/40' : ''
                      }`}
                    >
                      <div className="flex flex-col sm:flex-row sm:items-center gap-3 md:gap-5 flex-1 min-w-0">
                        <div className="shrink-0 sm:w-36 text-left">
                          <div className="flex items-center gap-2">
                            <span className="font-mono font-bold text-base text-slate-800">{form.serialId}</span>
                            {form.isUrgent && (
                              <span className="px-2 py-0.5 bg-red-100 text-red-600 text-xs font-bold rounded border border-red-200">
                                速件
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5 truncate">
                            {form.unit} · {form.applicant}
                          </div>
                        </div>

                        <div className="flex-1 min-w-0 text-left">
                          <div className={`font-bold text-base md:text-lg text-slate-800 truncate ${isVoided ? 'line-through text-slate-400' : ''}`}>
                            {form.subject || '無採購項目名稱'}
                          </div>
                          <div className="flex flex-wrap items-center gap-2 mt-1">
                            {form.subsidy && (
                              <span className="bg-green-50 text-green-700 px-2 py-0.5 rounded text-xs font-bold border border-green-100">
                                {form.subsidy}
                              </span>
                            )}
                            {form.vendor && (
                              <span className="text-xs text-slate-500">廠商：{form.vendor}</span>
                            )}
                            {form.receiverName && (
                              <span className="text-xs text-indigo-600 font-bold bg-indigo-50 px-2 py-0.5 rounded border border-indigo-100">
                                領：{form.receiverName}
                              </span>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center justify-between md:justify-end gap-4 pt-2 md:pt-0 border-t md:border-t-0 border-slate-100 shrink-0">
                        <div className="text-left md:text-right">
                          <div className={`text-lg font-black font-mono ${isVoided ? 'text-slate-400 line-through' : 'text-blue-600'}`}>
                            ${parseFloat(form.totalPrice || 0).toLocaleString()}
                          </div>
                          <div className="flex items-center md:justify-end gap-1.5 mt-0.5">
                            <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-xs font-bold ${
                              isVoided ? 'bg-slate-200 text-slate-600' : 'bg-slate-800 text-white'
                            }`}>
                              {isVoided ? <Ban size={12} /> : <CheckCircle2 size={12} />}
                              {statusInfo.label}
                            </span>
                          </div>
                        </div>
                        <div className="p-1.5 rounded-full bg-slate-100 text-slate-500">
                          {isExpanded ? <ChevronUp size={18} /> : <ChevronDown size={18} />}
                        </div>
                      </div>
                    </div>

                    {isExpanded && (
                      <div className="border-t border-slate-200 bg-slate-50/70 flex flex-col lg:flex-row text-left">
                        <div className="flex-1 p-5 md:p-6">
                          <h4 className="font-bold text-slate-700 text-base mb-4 flex items-center gap-2 border-b border-slate-200 pb-2.5">
                            <FileText size={18} className="text-indigo-600" />
                            申請單詳情
                            <span className="text-xs font-mono bg-white border border-slate-200 px-2 py-0.5 rounded text-slate-500">
                              {form.serialId}
                            </span>
                          </h4>

                          <div className="space-y-3 mb-5 text-sm">
                            <div className="flex items-center gap-3">
                              <span className="w-20 text-xs font-bold text-slate-500 text-right">申請日期</span>
                              <span className="font-mono bg-white px-2.5 py-1 rounded border border-slate-200 text-slate-800">
                                {form.applicationDate ? isoToMinguo(form.applicationDate) : '-'}
                              </span>
                            </div>

                            <div className="flex items-center gap-3">
                              <span className="w-20 text-xs font-bold text-slate-500 text-right">申請單位</span>
                              <div className="flex items-center gap-2 font-medium text-slate-800">
                                <Building size={15} className="text-slate-400" />
                                <span>{form.unit}</span>
                                <span className="text-slate-300">|</span>
                                <User size={15} className="text-slate-400" />
                                <span>{form.applicant}</span>
                              </div>
                            </div>

                            <div className="flex items-center gap-3">
                              <span className="w-20 text-xs font-bold text-slate-500 text-right">計畫補助</span>
                              <span className="bg-green-50 text-green-700 px-3 py-0.5 rounded-full font-bold border border-green-100 inline-flex items-center gap-1.5">
                                <Briefcase size={14} /> {form.subsidy || '無'}
                              </span>
                            </div>

                            <div className="flex items-center gap-3">
                              <span className="w-20 text-xs font-bold text-slate-500 text-right">廠商</span>
                              <span className="bg-blue-50 text-blue-700 px-3 py-0.5 rounded-full font-bold border border-blue-100 inline-flex items-center gap-1.5">
                                <Truck size={14} /> {form.vendor || '-'}
                              </span>
                            </div>

                            {form.receiverName && (
                              <div className="flex items-center gap-3">
                                <span className="w-20 text-xs font-bold text-slate-500 text-right">領回人</span>
                                <span className="bg-purple-50 text-purple-700 px-3 py-0.5 rounded-full font-bold border border-purple-100 inline-flex items-center gap-1.5">
                                  <CheckSquare size={14} /> {form.receiverName}
                                </span>
                              </div>
                            )}

                            {form.globalRemark && (
                              <div className="flex items-start gap-3">
                                <span className="w-20 text-xs font-bold text-slate-500 text-right mt-1.5">案件備註</span>
                                <div className="bg-yellow-50 text-yellow-800 px-3.5 py-1.5 rounded-2xl border border-yellow-200 whitespace-pre-wrap w-fit flex items-start gap-1.5 shadow-sm">
                                  <FileText size={15} className="mt-0.5 shrink-0" />
                                  <span className="font-medium leading-relaxed">{form.globalRemark}</span>
                                </div>
                              </div>
                            )}
                          </div>

                          <div className="bg-white rounded-xl border border-slate-200 overflow-hidden shadow-sm">
                            <table className="w-full text-sm">
                              <thead className="bg-slate-50 text-slate-600 font-bold border-b border-slate-200">
                                <tr>
                                  <th className="p-2.5 text-left">品項名稱</th>
                                  <th className="p-2.5 text-right">單價</th>
                                  <th className="p-2.5 text-center">數量</th>
                                  <th className="p-2.5 text-right">小計</th>
                                </tr>
                              </thead>
                              <tbody className="divide-y divide-slate-100">
                                {(form.items || []).map((item, idx) => (
                                  <tr key={idx}>
                                    <td className={`p-2.5 font-medium text-slate-800 ${isVoided ? 'line-through' : ''}`}>{item.subject}</td>
                                    <td className="p-2.5 text-right font-mono text-slate-600">${parseFloat(item.unitPrice || 0).toLocaleString()}</td>
                                    <td className="p-2.5 text-center text-slate-700">{item.quantity} {item.measureUnit}</td>
                                    <td className="p-2.5 text-right font-mono font-bold text-slate-900">${parseFloat(item.subtotal || 0).toLocaleString()}</td>
                                  </tr>
                                ))}
                                <tr className="bg-slate-50 font-bold border-t border-slate-200">
                                  <td colSpan={3} className="p-2.5 text-right text-slate-600">總金額</td>
                                  <td className={`p-2.5 text-right font-mono text-base ${isVoided ? 'text-slate-400 line-through' : 'text-blue-700'}`}>
                                    ${parseFloat(form.totalPrice || 0).toLocaleString()}
                                  </td>
                                </tr>
                              </tbody>
                            </table>
                          </div>
                        </div>

                        <div className="w-full lg:w-80 xl:w-96 border-t lg:border-t-0 lg:border-l border-slate-200 p-5 md:p-6 bg-white/60">
                          <h4 className="font-bold text-slate-700 text-base mb-4 flex items-center gap-2 border-b border-slate-200 pb-2.5">
                            <Clock size={18} className="text-indigo-600" />
                            操作歷程
                          </h4>
                          <div className="space-y-5 relative pl-2">
                            <div className="absolute top-2 bottom-2 left-[7px] w-0.5 bg-slate-200" />
                            {(form.logs || []).slice().reverse().map((log, idx) => (
                              <div key={idx} className="relative pl-6">
                                <div className={`absolute left-0 top-1.5 w-3.5 h-3.5 rounded-full border-2 ${
                                  idx === 0 ? 'bg-indigo-600 border-indigo-600' : 'bg-white border-slate-300'
                                }`} />
                                <div className="text-xs font-mono font-bold text-slate-500">
                                  {formatMinguoDateTime(log.timestamp)}
                                </div>
                                <div className={`text-sm mt-0.5 whitespace-pre-wrap ${
                                  log.note?.includes('退回')
                                    ? 'text-red-600 font-bold'
                                    : log.note?.includes('領回')
                                      ? 'text-purple-600 font-bold'
                                      : log.note?.includes('作廢')
                                        ? 'text-slate-400 line-through font-bold'
                                        : 'text-slate-800 font-medium'
                                }`}>
                                  {log.note || log.status}
                                </div>
                                <div className="text-xs text-slate-400 flex items-center gap-1 mt-0.5">
                                  <User size={12} /> {log.operator || '-'}
                                </div>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}

              {filteredForms.length > visibleCount && (
                <div className="pt-4 pb-6 flex flex-col sm:flex-row items-center justify-center gap-3">
                  <button
                    onClick={() => setVisibleCount(prev => prev + PAGE_RENDER_SIZE)}
                    className="px-6 py-2.5 bg-white border border-indigo-200 text-indigo-700 font-bold rounded-xl hover:bg-indigo-50 shadow-sm transition-all text-sm flex items-center gap-2"
                  >
                    <Layers size={16} />
                    載入更多單據（目前顯示 {visibleCount} / {filteredForms.length} 筆）
                  </button>
                  <button
                    onClick={() => setVisibleCount(filteredForms.length)}
                    className="px-4 py-2.5 text-slate-500 hover:text-slate-800 font-bold text-sm hover:bg-slate-200/60 rounded-xl transition-colors"
                  >
                    一次展開全部 ({filteredForms.length} 筆)
                  </button>
                </div>
              )}
            </div>
          )}
        </div>

        {deleteTarget && (
          <div className="fixed inset-0 z-[2000] flex items-center justify-center p-4 bg-black/50 backdrop-blur-sm">
            <div className="bg-white rounded-2xl shadow-2xl max-w-md w-full p-6 border border-red-200 text-left">
              <div className="flex items-start gap-3">
                <div className="p-2.5 bg-red-100 text-red-600 rounded-full shrink-0">
                  <Trash2 size={22} />
                </div>
                <div>
                  <h4 className="text-lg font-bold text-slate-800">確認刪除雲端歷史月份？</h4>
                  <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
                    即將從雲端移除「<b>{deleteTarget.monthLabel}</b>」（共 {deleteTarget.recordCount} 筆單據），刪除後同事將無法於線上查閱此月份。
                  </p>
                </div>
              </div>
              <div className="flex justify-end gap-2 mt-6">
                <button
                  onClick={() => setDeleteTarget(null)}
                  disabled={isDeleting}
                  className="px-4 py-2 text-sm font-bold text-slate-600 hover:bg-slate-100 rounded-xl transition-colors"
                >
                  取消
                </button>
                <button
                  onClick={handleConfirmDeleteArchive}
                  disabled={isDeleting}
                  className="px-5 py-2 text-sm font-bold bg-red-600 text-white hover:bg-red-700 rounded-xl shadow-sm transition-colors flex items-center gap-1.5"
                >
                  {isDeleting && <Loader2 size={14} className="animate-spin" />}
                  確認刪除
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
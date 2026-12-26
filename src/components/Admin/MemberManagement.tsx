import React from 'react';
import type { Member, UserRole } from '../../context/ExchangeContext';
import { validateEmail, validatePasswordStrength, hashPasswordBcrypt } from '../../utils/validation';
import { supabase, createEphemeralAuthClient } from '../../supabaseClient';
import './Members.css';

// Shared styles (copied from Dashboard to avoid circular dependency)
const inputStyle: React.CSSProperties = {
    width: '100%',
    padding: '12px 16px',
    background: 'rgba(255, 255, 255, 0.03)',
    border: '1px solid rgba(255, 255, 255, 0.1)',
    borderRadius: '8px',
    color: '#fff',
    outline: 'none',
    fontSize: '14px',
    transition: 'all 0.3s'
};

const saveButtonStyle: React.CSSProperties = {
    background: 'linear-gradient(135deg, #D4A731, #8B6914)',
    color: '#0a0e1a',
    padding: '12px 24px',
    borderRadius: '8px',
    border: 'none',
    fontWeight: 700,
    fontSize: '14px',
    cursor: 'pointer',
    alignSelf: 'flex-start',
    marginTop: '10px'
};

interface MemberManagementProps {
    localMembers: Member[];
    setLocalMembers: React.Dispatch<React.SetStateAction<Member[]>>;
    currentUserId?: string | null;
    currentUserRole?: UserRole;
    onToggleScreenLock?: (memberId: string, locked: boolean) => Promise<{ ok: boolean; error?: string }>;
    selectedMemberIds: Set<string>;
    memberSearch: string;
    setMemberSearch: (v: string) => void;
    memberRoleFilter: string;
    setMemberRoleFilter: (v: string) => void;
    handleBulkDelete: () => void;
    handleMemberChange: (index: number, field: string, value: string) => void;
    handleDeleteMember: (index: number) => void;
    handleSaveSettings: () => void;
    handleSaveMembers?: () => void;
    toggleSelectMember: (id: string) => void;
    handleSelectAll: (filtered: Member[]) => void;
    getRoleColor: (role: string) => { bg: string; text: string; border: string };
    getInitials: (name: string) => string;
    updateMemberPassword: (memberId: string, newPassword: string, oldEmail?: string) => Promise<boolean>;
    onMembersSynced?: () => void;
}

const AVATAR_COLORS = ['#D4AF37', '#3b82f6', '#10b981', '#f59e0b', '#8b5cf6', '#ec4899', '#ef4444'];
const getAvatarColor = (name: string) => {
    let h = 0;
    for (let i = 0; i < name.length; i++) h = name.charCodeAt(i) + ((h << 5) - h);
    return AVATAR_COLORS[Math.abs(h) % AVATAR_COLORS.length];
};

const MemberManagement: React.FC<MemberManagementProps> = ({
    localMembers, setLocalMembers,
    currentUserId,
    currentUserRole,
    onToggleScreenLock,
    selectedMemberIds,
    memberSearch, setMemberSearch,
    memberRoleFilter, setMemberRoleFilter,
    handleBulkDelete,
    handleMemberChange,
    handleDeleteMember,
    handleSaveSettings,
    handleSaveMembers,
    toggleSelectMember,
    handleSelectAll,
    getRoleColor,
    getInitials,
    updateMemberPassword,
    onMembersSynced,
}) => {
    const onSaveMembersClick = handleSaveMembers || handleSaveSettings;
    const isProtectedMember = (m: Member) =>
        m.role === 'Admin' || m.username.toLowerCase() === 'admin' || (Boolean(currentUserId) && m.id === currentUserId);
    const canToggleScreenLock = (m: Member) => {
        if (!onToggleScreenLock || isProtectedMember(m)) return false;
        if (currentUserRole === 'Admin') return m.role === 'Yönetici' || m.role === 'Üye';
        if (currentUserRole === 'Yönetici') return m.role === 'Üye';
        return false;
    };
    const [lockingMemberId, setLockingMemberId] = React.useState<string | null>(null);
    const filteredMembers = localMembers
        .filter((member) => {
            const matchesSearch = member.name.toLowerCase().includes(memberSearch.toLowerCase()) ||
                member.username.toLowerCase().includes(memberSearch.toLowerCase());
            const matchesRole = memberRoleFilter === '' || member.role === memberRoleFilter;
            return matchesSearch && matchesRole;
        })
        .sort((a, b) => {
            const roleOrder = { 'Admin': 0, 'Yönetici': 1, 'Üye': 2 };
            const roleA = roleOrder[a.role as keyof typeof roleOrder] ?? 99;
            const roleB = roleOrder[b.role as keyof typeof roleOrder] ?? 99;
            if (roleA !== roleB) return roleA - roleB;
            return a.name.localeCompare(b.name, 'tr', { sensitivity: 'base' });
        });
    const selectableFilteredMembers = filteredMembers.filter((m) => !isProtectedMember(m));
    const allFilteredSelected = selectableFilteredMembers.length > 0
        && selectableFilteredMembers.every((m) => selectedMemberIds.has(m.id));
    const activeCount = localMembers.filter(m => m.status === 'Aktif').length;
    const adminCount = localMembers.filter(m => m.role === 'Admin').length;
    const managerCount = localMembers.filter(m => m.role === 'Yönetici').length;

    const disabledStyle = { opacity: 0.5, cursor: 'not-allowed' as const };

    // Edit modal state
    const [editMemberId, setEditMemberId] = React.useState<string | null>(null);
    const [editName, setEditName] = React.useState('');
    const [editUsername, setEditUsername] = React.useState('');
    const [editEmail, setEditEmail] = React.useState('');
    const [editShopName, setEditShopName] = React.useState('');
    const [editPwNew, setEditPwNew] = React.useState('');
    const [editPwConfirm, setEditPwConfirm] = React.useState('');
    const [editPwError, setEditPwError] = React.useState<string | null>(null);
    const [editPwSaving, setEditPwSaving] = React.useState(false);

    // Add modal state
    const [showAddModal, setShowAddModal] = React.useState(false);
    const [addName, setAddName] = React.useState('');
    const [addUsername, setAddUsername] = React.useState('');
    const [addEmail, setAddEmail] = React.useState('');
    const [addShopName, setAddShopName] = React.useState('');
    const [addPassword, setAddPassword] = React.useState('');
    const [addRole, setAddRole] = React.useState('Üye');
    const [addError, setAddError] = React.useState<string | null>(null);
    const [addSaving, setAddSaving] = React.useState(false);

    // Role manager state
    const [showRoleManager, setShowRoleManager] = React.useState(false);

    React.useEffect(() => {
        if (!editMemberId && !showAddModal && !showRoleManager) return;
        const handleEsc = (e: KeyboardEvent) => {
            if (e.key === 'Escape') {
                e.preventDefault();
                if (editMemberId) setEditMemberId(null);
                else if (showAddModal) setShowAddModal(false);
                else if (showRoleManager) setShowRoleManager(false);
            }
        };
        window.addEventListener('keydown', handleEsc);
        return () => window.removeEventListener('keydown', handleEsc);
    }, [editMemberId, showAddModal, showRoleManager]);

    const handleAddMemberClick = () => {
        setAddName(''); setAddUsername(''); setAddEmail(''); setAddShopName('');
        setAddPassword(''); setAddRole('Üye'); setAddError(null);
        setShowAddModal(true);
    };

    return (
        <div className="members-page" style={{ display: 'flex', flexDirection: 'column', gap: '24px' }}>
            <div className="page-header" style={{ marginBottom: 0, justifyContent: 'flex-end' }}>
                <div className="header-actions">
                    {selectedMemberIds.size > 0 && (
                        <button
                            className="btn btn-red"
                            onClick={handleBulkDelete}
                            style={{
                                background: 'rgba(239, 68, 68, 0.15)', color: '#F87171',
                                border: '1px solid rgba(239, 68, 68, 0.3)', padding: '8px 16px',
                                borderRadius: '8px', fontWeight: 600, fontSize: '13px',
                                cursor: 'pointer', display: 'flex', alignItems: 'center', gap: '6px'
                            }}
                        >
                            🗑 Seçilenleri Sil ({selectedMemberIds.size})
                        </button>
                    )}
                    <button className="btn btn-purple" onClick={() => setShowRoleManager(true)}>
                        <span style={{ fontSize: '16px' }}>🛡</span> Tüm Rolleri Yönet
                    </button>
                    <button className="btn btn-gold" onClick={handleAddMemberClick}>
                        <span style={{ fontSize: '16px' }}>＋</span> Yeni Kullanıcı Ekle
                    </button>
                </div>
            </div>

            {/* Stats Overview */}
            <div className="stats-grid">
                <div className="stat-card">
                    <div className="stat-top">
                        <div className="stat-icon-wrap" style={{ background: 'rgba(212,175,55,0.1)' }}>👥</div>
                        <span className="stat-trend trend-up">Toplam</span>
                    </div>
                    <div className="stat-value" style={{ color: 'var(--gold)' }}>{localMembers.length}</div>
                    <div className="stat-label">Toplam Üye</div>
                    <div className="stat-bar"><div className="stat-bar-fill" style={{ width: '100%', background: 'linear-gradient(90deg,#8a7020,#D4AF37)' }}></div></div>
                </div>
                <div className="stat-card">
                    <div className="stat-top">
                        <div className="stat-icon-wrap" style={{ background: 'rgba(16,185,129,0.1)' }}>✅</div>
                        <span className="stat-trend trend-up">Aktif</span>
                    </div>
                    <div className="stat-value" style={{ color: 'var(--green)' }}>{activeCount}</div>
                    <div className="stat-label">Aktif Üye</div>
                    <div className="stat-bar"><div className="stat-bar-fill" style={{ width: '100%', background: 'linear-gradient(90deg,#059669,#10b981)' }}></div></div>
                </div>
                <div className="stat-card">
                    <div className="stat-top">
                        <div className="stat-icon-wrap" style={{ background: 'rgba(239,68,68,0.1)' }}>🛡</div>
                        <span className="stat-trend trend-neutral">Rol</span>
                    </div>
                    <div className="stat-value" style={{ color: 'var(--red)' }}>{adminCount}</div>
                    <div className="stat-label">Admin</div>
                    <div className="stat-bar"><div className="stat-bar-fill" style={{ width: '25%', background: 'linear-gradient(90deg,#991b1b,#ef4444)' }}></div></div>
                </div>
                <div className="stat-card">
                    <div className="stat-top">
                        <div className="stat-icon-wrap" style={{ background: 'rgba(245,158,11,0.1)' }}>⚙️</div>
                        <span className="stat-trend trend-neutral">Rol</span>
                    </div>
                    <div className="stat-value" style={{ color: 'var(--amber)' }}>{managerCount}</div>
                    <div className="stat-label">Yönetici</div>
                    <div className="stat-bar"><div className="stat-bar-fill" style={{ width: '50%', background: 'linear-gradient(90deg,#92400e,#f59e0b)' }}></div></div>
                </div>
            </div>

            {/* Member Cards */}
            <div className="content-card">
                {/* Toolbar */}
                <div className="content-toolbar">
                    <div className="toolbar-left">
                        <div className="toolbar-title">Kullanıcı Listesi</div>
                        <div className="toolbar-sub">{localMembers.length} kayıt · {activeCount} aktif</div>
                    </div>
                    <div className="toolbar-right">
                        <div className="search-wrap">
                            <span className="search-icon">🔍</span>
                            <input
                                className="search-input" type="text"
                                placeholder="İsim veya kullanıcı adı ara..."
                                value={memberSearch}
                                onChange={(e) => setMemberSearch(e.target.value)}
                            />
                        </div>
                        <select className="filter-select" value={memberRoleFilter} onChange={(e) => setMemberRoleFilter(e.target.value)}>
                            <option value="">Tüm Roller</option>
                            <option value="Admin">Admin</option>
                            <option value="Yönetici">Yönetici</option>
                            <option value="Üye">Üye</option>
                        </select>
                    </div>
                </div>

                {/* Table Header */}
                <div className="table-head">
                    <div className="th" style={{ width: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 4px' }}>
                        <input
                            type="checkbox"
                            disabled={selectableFilteredMembers.length === 0}
                            style={{ cursor: selectableFilteredMembers.length === 0 ? 'not-allowed' : 'pointer', margin: 0, width: '12px', height: '12px' }}
                            checked={allFilteredSelected}
                            onChange={() => handleSelectAll(selectableFilteredMembers)}
                        />
                    </div>
                    <div className="th">ÜYE BİLGİSİ</div>
                    <div className="th">KULLANICI ADI</div>
                    <div className="th">ŞİFRE</div>
                    <div className="th">YETKİ / ROL</div>
                    <div className="th tc">DURUM</div>
                    <div className="th tc">İŞLEM</div>
                </div>

                {/* Member Rows */}
                <div>
                    {filteredMembers.map((member) => {
                            const globalIndex = localMembers.findIndex(m => m.id === member.id);
                            const initials = getInitials(member.name);
                            const isPinned = isProtectedMember(member);
                            const rowStyle = isPinned ? disabledStyle : {};
                            let roleClass = 'rol-Üye';
                            if (member.role === 'Admin') roleClass = 'rol-Admin';
                            if (member.role === 'Yönetici') roleClass = 'rol-Yönetici';

                            return (
                                <div key={member.id} className={`member-row row-${member.role}`} style={{ animationDelay: `${globalIndex * 0.06}s` }}>
                                    <div className="td" style={{ width: '30px', display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 4px' }}>
                                        <input type="checkbox" disabled={isPinned} checked={selectedMemberIds.has(member.id)}
                                            onChange={() => toggleSelectMember(member.id)}
                                            style={{ cursor: isPinned ? 'not-allowed' : 'pointer', accentColor: '#D4AF37', margin: 0, width: '12px', height: '12px' }}
                                        />
                                    </div>
                                    <div className="td">
                                        <div className="member-info" style={rowStyle}>
                                            <div className="member-avatar" style={{ background: getAvatarColor(member.name) }}>{initials}</div>
                                            <div style={{ width: '100%' }}>
                                                <div className="member-name-input" style={{ padding: '2px 0' }}>{member.name}</div>
                                                <div className="member-email">{member.email || `${member.username}@kurmatik.local`}</div>
                                            </div>
                                        </div>
                                    </div>
                                    <div className="td">
                                        <div className="username-cell" style={rowStyle}>
                                            <span className="username-at">@</span>
                                            <div className="username-input" style={{ padding: '2px 0' }}>{member.username}</div>
                                        </div>
                                    </div>
                                    <div className="td">
                                        <div className="password-cell" style={{ ...rowStyle, display: 'flex', alignItems: 'center', gap: '8px' }}>
                                            <span className="password-dots" style={{ fontSize: '13px', color: '#8B97B8', fontStyle: 'italic' }}>[GİZLİ]</span>
                                        </div>
                                    </div>
                                    <div className="td">
                                        <div className="rol-select-wrap">
                                            <select className={`rol-select ${roleClass}`} disabled={isPinned} value={member.role}
                                                onChange={(e) => handleMemberChange(globalIndex, 'role', e.target.value)}>
                                                {member.role === 'Admin' && <option value="Admin">🛡️ Admin</option>}
                                                <option value="Yönetici">⚙️ Yönetici</option>
                                                <option value="Üye">👤 Üye</option>
                                            </select>
                                            {!isPinned && <span className="rol-chevron">▾</span>}
                                        </div>
                                    </div>
                                    <div className="td tc">
                                        <div className="durum-wrap" style={{ justifyContent: 'center' }}>
                                            <div className={`toggle-track ${member.status === 'Aktif' ? 'on' : 'off'}`}
                                                onClick={() => { if (!isPinned) { const newVal = member.status === 'Aktif' ? 'Pasif' : 'Aktif'; handleMemberChange(globalIndex, 'status', newVal); } }}
                                                style={isPinned ? { cursor: 'not-allowed', opacity: 0.5 } : {}}
                                            >
                                                <div className="toggle-thumb"></div>
                                            </div>
                                            <span className={`durum-text ${member.status === 'Aktif' ? 'on' : 'off'}`}>
                                                {member.status === 'Aktif' ? 'Aktif' : 'Pasif'}
                                            </span>
                                        </div>
                                    </div>
                                    <div className="td tc">
                                        <div className="action-group">
                                            <button className="action-btn action-edit" title="Düzenle" disabled={isPinned}
                                                onClick={() => {
                                                    setEditMemberId(member.id);
                                                    setEditName(member.name);
                                                    setEditUsername(member.username);
                                                    setEditEmail(member.email || '');
                                                    setEditShopName(member.shopName || '');
                                                    setEditPwNew(''); setEditPwConfirm(''); setEditPwError(null);
                                                }}>✎</button>
                                            {onToggleScreenLock && (
                                                <button
                                                    type="button"
                                                    className={`action-btn action-lock${member.screenLocked ? ' locked' : ''}`}
                                                    title={
                                                        !canToggleScreenLock(member)
                                                            ? (currentUserRole === 'Yönetici' && member.role === 'Yönetici'
                                                                ? 'Yönetici yalnızca Üye ekranını karartabilir'
                                                                : 'Bu hesabın ekranı kilitlenemez')
                                                            : (member.screenLocked ? 'Ekran Kilidini Aç' : 'Ekranı Karart (YÖNETİCİNİZİ ARAYINIZ)')
                                                    }
                                                    aria-label={member.screenLocked ? `${member.username} ekran kilidini aç` : `${member.username} ekranını karart`}
                                                    disabled={!canToggleScreenLock(member) || lockingMemberId === member.id}
                                                    onClick={async () => {
                                                        if (!canToggleScreenLock(member) || !onToggleScreenLock) return;
                                                        const nextLocked = !member.screenLocked;
                                                        const okConfirm = window.confirm(
                                                            nextLocked
                                                                ? `@${member.username} ekranı karartılıp "YÖNETİCİNİZİ ARAYINIZ" mesajı gösterilsin mi?`
                                                                : `@${member.username} ekran kilidi açılsın mı?`
                                                        );
                                                        if (!okConfirm) return;
                                                        setLockingMemberId(member.id);
                                                        const res = await onToggleScreenLock(member.id, nextLocked);
                                                        setLockingMemberId(null);
                                                        if (!res.ok) {
                                                            alert('Ekran karartma işlemi başarısız: ' + (res.error || 'Yetki hatası'));
                                                            return;
                                                        }
                                                        setLocalMembers((prev) =>
                                                            prev.map((m) => (m.id === member.id ? { ...m, screenLocked: nextLocked } : m))
                                                        );
                                                    }}
                                                >
                                                    {member.screenLocked ? '🔓' : '🔒'}
                                                </button>
                                            )}
                                            <button className="action-btn action-delete" title="Sil" disabled={isPinned}
                                                onClick={() => handleDeleteMember(globalIndex)}>✕</button>
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                </div>

                {/* Footer */}
                <div className="table-footer">
                    <div className="footer-info"><strong>{localMembers.length}</strong> üye kaydı · <strong>{activeCount}</strong> aktif</div>
                    <button className="save-btn" onClick={onSaveMembersClick}>💾 Değişiklikleri Kaydet</button>
                </div>
            </div>

            {/* Member Edit Modal */}
            {editMemberId && (
                <div role="dialog" aria-modal="true" aria-label="Üye Düzenle" onClick={() => setEditMemberId(null)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
                    <div onClick={e => e.stopPropagation()} style={{ background: '#141C32', borderRadius: '16px', border: '1px solid rgba(212,175,55,0.3)', padding: '30px', maxWidth: '400px', width: '90%', boxShadow: '0 20px 60px rgba(0,0,0,0.5)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
                            <h3 style={{ color: '#F5D56E', fontSize: '20px', margin: 0, fontWeight: 700 }}>✎ Üye Düzenle</h3>
                            <button onClick={() => setEditMemberId(null)} style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', color: '#F87171', width: '36px', height: '36px', borderRadius: '10px', cursor: 'pointer', fontSize: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>✕</button>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                            <div>
                                <label style={{ display: 'block', fontSize: '13px', color: '#94a3b8', marginBottom: '6px' }}>Ad Soyad</label>
                                <input type="text" value={editName} onChange={e => setEditName(e.target.value)} style={{ ...inputStyle, boxSizing: 'border-box' }} />
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '13px', color: '#94a3b8', marginBottom: '6px' }}>Kullanıcı Adı</label>
                                <input type="text" value={editUsername} onChange={e => setEditUsername(e.target.value)} style={{ ...inputStyle, boxSizing: 'border-box' }} />
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '13px', color: '#94a3b8', marginBottom: '6px' }}>E-Posta</label>
                                <input type="email" value={editEmail} onChange={e => { setEditEmail(e.target.value); setEditPwError(null); }} style={{ ...inputStyle, boxSizing: 'border-box' }} placeholder="ornek@email.com (boşsa otomatik)" />
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '13px', color: '#94a3b8', marginBottom: '6px' }}>Dükkan İsmi</label>
                                <input type="text" value={editShopName} onChange={e => setEditShopName(e.target.value)} style={{ ...inputStyle, boxSizing: 'border-box' }} />
                            </div>
                            <div style={{ height: '1px', background: 'rgba(255,255,255,0.05)', margin: '8px 0' }}></div>
                            <div style={{ fontSize: '13px', color: '#94a3b8' }}>Şifre Güncelle (Değiştirmek istemiyorsanız boş bırakın)</div>
                            <div>
                                <label style={{ display: 'block', fontSize: '13px', color: '#94a3b8', marginBottom: '6px' }}>Yeni Şifre</label>
                                <input type="password" value={editPwNew} onChange={e => { setEditPwNew(e.target.value); setEditPwError(null); }} style={{ ...inputStyle, boxSizing: 'border-box' }} placeholder="••••••••" />
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '13px', color: '#94a3b8', marginBottom: '6px' }}>Yeni Şifre (Tekrar)</label>
                                <input type="password" value={editPwConfirm} onChange={e => { setEditPwConfirm(e.target.value); setEditPwError(null); }} style={{ ...inputStyle, boxSizing: 'border-box' }} placeholder="••••••••" />
                            </div>
                            {editPwError && <div style={{ color: '#F87171', fontSize: '12px' }}>{editPwError}</div>}
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '24px' }}>
                            <button onClick={() => setEditMemberId(null)} style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: '#8B97B8', padding: '10px 20px', borderRadius: '8px', cursor: 'pointer', fontWeight: 600, fontSize: '13px' }}>İptal</button>
                            <button disabled={editPwSaving}
                                onClick={async () => {
                                    if (!editName.trim() || !editUsername.trim()) {
                                        setEditPwError('Ad Soyad ve Kullanıcı Adı boş bırakılamaz.');
                                        return;
                                    }
                                    const cleanEditUser = editUsername.trim();
                                    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(cleanEditUser)) {
                                        setEditPwError('Kullanıcı adı 3-32 karakter olmalı ve yalnızca harf, rakam, nokta, alt çizgi veya tire içermelidir.');
                                        return;
                                    }
                                    const rawEditEmail = editEmail.trim().toLowerCase();
                                    const cleanEditEmail = rawEditEmail.endsWith('@kurmatik.local') ? '' : rawEditEmail;
                                    if (cleanEditEmail && !validateEmail(cleanEditEmail)) {
                                        setEditPwError('Lütfen geçerli bir e-posta adresi girin veya boş bırakın.');
                                        return;
                                    }
                                    if (localMembers.some((m) =>
                                        m.id !== editMemberId && (
                                            m.username.toLowerCase() === cleanEditUser.toLowerCase() ||
                                            (cleanEditEmail && m.email && m.email.toLowerCase() === cleanEditEmail)
                                        )
                                    )) {
                                        setEditPwError('Bu kullanıcı adı veya e-posta başka bir üyede kayıtlı.');
                                        return;
                                    }
                                    if (editPwNew) {
                                        const pwCheck = validatePasswordStrength(editPwNew);
                                        if (!pwCheck.isValid) { setEditPwError(pwCheck.message); return; }
                                        if (editPwNew !== editPwConfirm) { setEditPwError('Şifreler eşleşmiyor.'); return; }
                                    }
                                    setEditPwSaving(true);
                                    const prevMember = localMembers.find(m => m.id === editMemberId);
                                    const oldEmail = (prevMember?.email && prevMember.email.trim())
                                        ? prevMember.email.trim()
                                        : `${prevMember?.username || cleanEditUser}@kurmatik.local`;
                                    const nextAuthEmail = cleanEditEmail || `${cleanEditUser.toLowerCase()}@kurmatik.local`;
                                    const dbEmailVal = cleanEditEmail || null;
                                    const { data: updRows, error: updErr } = await supabase
                                        .from('members')
                                        .update({
                                            name: editName.trim(),
                                            username: cleanEditUser,
                                            email: dbEmailVal,
                                            shop_name: editShopName.trim() || null,
                                        })
                                        .eq('id', editMemberId!)
                                        .select('id');
                                    if (updErr || !updRows || updRows.length === 0) {
                                        setEditPwError('Bilgiler güncellenemedi: ' + (updErr?.message || 'Yetki sınırı (RLS)'));
                                        setEditPwSaving(false);
                                        return;
                                    }
                                    const cleanEditShopName = editShopName.trim() || null;
                                    if (prevMember && (prevMember.shopName || null) !== cleanEditShopName) {
                                        await Promise.resolve(
                                            supabase
                                                .from('member_settings')
                                                .update({ shop_name: cleanEditShopName })
                                                .eq('member_id', editMemberId!)
                                        ).catch(() => {});
                                    }
                                    const index = localMembers.findIndex(m => m.id === editMemberId);
                                    if (index > -1) {
                                        const newMembers = [...localMembers];
                                        newMembers[index] = {
                                            ...newMembers[index],
                                            name: editName.trim(),
                                            username: cleanEditUser,
                                            email: dbEmailVal ?? undefined,
                                            shopName: editShopName.trim(),
                                        };
                                        setLocalMembers(newMembers);
                                    }
                                    if (editPwNew) {
                                        const ok = await updateMemberPassword(editMemberId!, editPwNew, oldEmail);
                                        if (!ok) { setEditPwError('Şifre güncellenirken hata oluştu.'); setEditPwSaving(false); return; }
                                    } else if (prevMember && (prevMember.username !== cleanEditUser || oldEmail.toLowerCase() !== nextAuthEmail.toLowerCase()) && typeof supabase.rpc === 'function') {
                                        await Promise.resolve(
                                            supabase.rpc('sync_auth_user_credentials', {
                                                p_member_id: editMemberId!,
                                                p_plain_password: null,
                                                p_old_email: oldEmail,
                                            })
                                        ).catch(() => {});
                                    }
                                    onMembersSynced?.();
                                    setEditPwSaving(false);
                                    setEditMemberId(null);
                                }}
                                style={{ ...saveButtonStyle, marginTop: 0, padding: '10px 20px', borderRadius: '8px', display: 'flex', alignItems: 'center', gap: '6px', opacity: editPwSaving ? 0.6 : 1 }}
                            >💾 {editPwSaving ? 'Kaydediliyor...' : 'Kaydet'}</button>
                        </div>
                    </div>
                </div>
            )}

            {/* Add Member Modal */}
            {showAddModal && (
                <div role="dialog" aria-modal="true" aria-label="Yeni Üye Ekle" onClick={() => setShowAddModal(false)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
                    <div onClick={e => e.stopPropagation()} style={{ background: '#141C32', borderRadius: '16px', border: '1px solid rgba(99,102,241,0.3)', padding: '30px', maxWidth: '400px', width: '90%', boxShadow: '0 20px 60px rgba(0,0,0,0.5)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
                            <h3 style={{ color: '#F5D56E', fontSize: '20px', margin: 0, fontWeight: 700 }}>➕ Yeni Üye Ekle</h3>
                            <button onClick={() => setShowAddModal(false)} style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', color: '#F87171', width: '36px', height: '36px', borderRadius: '10px', cursor: 'pointer', fontSize: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>✕</button>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '16px' }}>
                            <div>
                                <label style={{ display: 'block', fontSize: '13px', color: '#94a3b8', marginBottom: '6px' }}>Ad Soyad</label>
                                <input type="text" value={addName} onChange={e => { setAddName(e.target.value); setAddError(null); }} style={{ ...inputStyle, boxSizing: 'border-box' }} placeholder="Kullanıcının tam adı" />
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '13px', color: '#94a3b8', marginBottom: '6px' }}>Kullanıcı Adı</label>
                                <input type="text" value={addUsername} onChange={e => { setAddUsername(e.target.value); setAddError(null); }} style={{ ...inputStyle, boxSizing: 'border-box' }} placeholder="Örn: ahmet" />
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '13px', color: '#94a3b8', marginBottom: '6px' }}>E-Posta (Opsiyonel)</label>
                                <input type="email" value={addEmail} onChange={e => { setAddEmail(e.target.value); setAddError(null); }} style={{ ...inputStyle, boxSizing: 'border-box' }} placeholder="Boş bırakılırsa otomatik tanımlanır" />
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '13px', color: '#94a3b8', marginBottom: '6px' }}>Dükkan İsmi</label>
                                <input type="text" value={addShopName} onChange={e => { setAddShopName(e.target.value); setAddError(null); }} style={{ ...inputStyle, boxSizing: 'border-box' }} placeholder="Örn: SADO SARRAFİYE" />
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '13px', color: '#94a3b8', marginBottom: '6px' }}>Şifre</label>
                                <input type="password" value={addPassword} onChange={e => { setAddPassword(e.target.value); setAddError(null); }} style={{ ...inputStyle, boxSizing: 'border-box' }} placeholder="••••••••" />
                            </div>
                            <div>
                                <label style={{ display: 'block', fontSize: '13px', color: '#94a3b8', marginBottom: '6px' }}>Rol</label>
                                <select value={addRole} onChange={e => setAddRole(e.target.value)} style={{ ...inputStyle, boxSizing: 'border-box' }}>
                                    <option value="Yönetici">⚙️ Yönetici</option>
                                    <option value="Üye">👤 Üye</option>
                                </select>
                            </div>
                            {addError && <div style={{ color: '#F87171', fontSize: '12px' }}>{addError}</div>}
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '24px' }}>
                            <button onClick={() => setShowAddModal(false)} style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: '#8B97B8', padding: '10px 20px', borderRadius: '8px', cursor: 'pointer', fontWeight: 600, fontSize: '13px' }}>İptal</button>
                            <button disabled={addSaving}
                                onClick={async () => {
                                    if (!addName.trim() || !addUsername.trim() || !addPassword.trim()) { setAddError('Tüm alanları doldurun.'); return; }
                                    const cleanUser = addUsername.trim();
                                    if (!/^[a-zA-Z0-9._-]{3,32}$/.test(cleanUser)) {
                                        setAddError('Kullanıcı adı 3-32 karakter olmalı ve yalnızca harf, rakam, nokta, alt çizgi veya tire içermelidir.');
                                        return;
                                    }
                                    const rawAddEmail = addEmail.trim().toLowerCase();
                                    const cleanAddEmail = rawAddEmail.endsWith('@kurmatik.local') ? '' : rawAddEmail;
                                    if (cleanAddEmail && !validateEmail(cleanAddEmail)) {
                                        setAddError('Lütfen geçerli bir e-posta adresi girin veya boş bırakın.');
                                        return;
                                    }
                                    const memberEmail = cleanAddEmail || `${cleanUser.toLowerCase()}@kurmatik.local`;
                                    const dbAddEmail = cleanAddEmail || null;
                                    if (localMembers.some(m =>
                                        m.username.toLowerCase() === cleanUser.toLowerCase() ||
                                        (m.email && m.email.toLowerCase() === memberEmail)
                                    )) {
                                        setAddError('Bu kullanıcı adı veya e-posta adresi zaten kayıtlı.');
                                        return;
                                    }
                                    const pwValidation = validatePasswordStrength(addPassword);
                                    if (!pwValidation.isValid) { setAddError(pwValidation.message); return; }
                                    setAddSaving(true);
                                    try {
                                        const hashedPw = await hashPasswordBcrypt(addPassword, 10);
                                        const shopNameVal = addShopName.trim() || `${addName.trim().toUpperCase()} SARRAFİYE`;

                                        // 1. Önce Admin oturumunu bozmayan izole istemciyle Supabase Authentication (auth.users) kaydını paralel oluştur
                                        let newId: string = crypto.randomUUID();
                                        try {
                                            if (typeof createEphemeralAuthClient === 'function') {
                                                const ephemeral = createEphemeralAuthClient();
                                                const { data: authSignUp, error: authSignUpErr } = await ephemeral.auth.signUp({
                                                    email: memberEmail,
                                                    password: addPassword,
                                                    options: {
                                                        data: {
                                                            name: addName.trim(),
                                                            username: cleanUser,
                                                            shop_name: shopNameVal,
                                                        },
                                                    },
                                                });
                                                if (authSignUp?.user?.id) {
                                                    newId = authSignUp.user.id;
                                                } else if (authSignUpErr && !/already registered/i.test(authSignUpErr.message || '')) {
                                                    console.warn('Ephemeral auth.signUp uyarısı (SQL RPC ile tamamlanacak):', authSignUpErr.message);
                                                }
                                            }
                                        } catch (authCreateErr) {
                                            console.warn('Ephemeral Auth oluşturma yedeğe devredildi:', authCreateErr);
                                        }

                                        // 2. Database (public.members) kaydını birebir aynı UUID ile ekle
                                        const newMember = {
                                            id: newId,
                                            name: addName.trim(),
                                            username: cleanUser,
                                            email: dbAddEmail ?? undefined,
                                            shopName: shopNameVal,
                                            password: '',
                                            role: addRole as UserRole,
                                            status: 'Aktif' as const,
                                        };
                                        const { data: insRows, error: dbError } = await supabase
                                            .from('members')
                                            .insert([{
                                                id: newId,
                                                name: addName.trim(),
                                                username: cleanUser,
                                                email: dbAddEmail,
                                                shop_name: shopNameVal,
                                                password: hashedPw,
                                                role: addRole,
                                                status: 'Aktif',
                                            }])
                                            .select('id');
                                        if (dbError || !insRows || insRows.length === 0) {
                                            setAddError('Kayıt hatası: ' + (dbError?.message || 'Yetki sınırı (RLS)'));
                                            setAddSaving(false);
                                            return;
                                        }

                                        // 3. auth.users kaydını onayla / eksikse veritabanı tarafında da birebir aynı UUID ile oluştur
                                        if (typeof supabase.rpc === 'function') {
                                            await Promise.resolve(
                                                supabase.rpc('sync_auth_user_credentials', {
                                                    p_member_id: newId,
                                                    p_plain_password: addPassword,
                                                    p_old_email: null,
                                                })
                                            ).catch(() => {});
                                        }

                                        // 4. Local UI state ve üst ExchangeContext listesini anında eşitle
                                        setLocalMembers([...localMembers, newMember]);
                                        onMembersSynced?.();
                                        setAddSaving(false);
                                        setShowAddModal(false);
                                    } catch (unexpectedErr) {
                                        console.error('Yeni üye ekleme hatası:', unexpectedErr);
                                        setAddError('Beklenmeyen bir hata oluştu.');
                                        setAddSaving(false);
                                    }
                                }}
                                style={{ ...saveButtonStyle, marginTop: 0, padding: '10px 20px', borderRadius: '8px', display: 'flex', alignItems: 'center', gap: '6px', opacity: addSaving ? 0.6 : 1 }}
                            >➕ Ekle</button>
                        </div>
                    </div>
                </div>
            )}

            {/* Role Management Modal */}
            {showRoleManager && (
                <div role="dialog" aria-modal="true" aria-label="Rol Yönetimi" onClick={() => setShowRoleManager(false)} style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, background: 'rgba(0,0,0,0.82)', display: 'flex', alignItems: 'center', justifyContent: 'center', zIndex: 1000 }}>
                    <div onClick={e => e.stopPropagation()} style={{ background: '#141C32', borderRadius: '16px', border: '1px solid rgba(99,102,241,0.3)', padding: '30px', maxWidth: '700px', width: '90%', maxHeight: '80vh', overflowY: 'auto', boxShadow: '0 20px 60px rgba(0,0,0,0.5)' }}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '24px' }}>
                            <h3 style={{ color: '#F5D56E', fontSize: '20px', margin: 0, fontWeight: 700 }}>⚙️ Rol Yönetimi</h3>
                            <button onClick={() => setShowRoleManager(false)} style={{ background: 'rgba(239,68,68,0.1)', border: '1px solid rgba(239,68,68,0.3)', color: '#F87171', width: '36px', height: '36px', borderRadius: '10px', cursor: 'pointer', fontSize: '18px', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>✕</button>
                        </div>
                        <div style={{ display: 'flex', flexDirection: 'column', gap: '12px' }}>
                            {localMembers.map((member, index) => {
                                const isPinned = isProtectedMember(member);
                                const roleColor = getRoleColor(member.role);
                                return (
                                    <div key={member.id} style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '14px 18px', background: 'rgba(0,0,0,0.25)', borderRadius: '12px', border: '1px solid rgba(255,255,255,0.05)', opacity: isPinned ? 0.5 : 1 }}>
                                        <div style={{ display: 'flex', alignItems: 'center', gap: '12px' }}>
                                            <div style={{ width: '36px', height: '36px', borderRadius: '10px', background: `linear-gradient(135deg, ${roleColor.bg}, ${roleColor.border})`, border: `1px solid ${roleColor.border}`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: '13px', fontWeight: 800, color: roleColor.text }}>{getInitials(member.name)}</div>
                                            <div>
                                                <div style={{ color: '#C8D4E8', fontWeight: 600, fontSize: '14px' }}>{member.name}</div>
                                                <div style={{ color: '#5A6480', fontSize: '12px' }}>@{member.username}</div>
                                            </div>
                                        </div>
                                        <select disabled={isPinned}
                                            style={{ padding: '8px 14px', background: roleColor.bg, border: `1px solid ${roleColor.border}`, borderRadius: '8px', color: roleColor.text, fontWeight: 700, fontSize: '13px', outline: 'none', cursor: isPinned ? 'not-allowed' : 'pointer' }}
                                            value={member.role}
                                            onChange={(e) => handleMemberChange(index, 'role', e.target.value)}>
                                            {member.role === 'Admin' && <option value="Admin" style={{ background: '#0a0e1a' }}>🛡️ Admin</option>}
                                            <option value="Yönetici" style={{ background: '#0a0e1a' }}>⚙️ Yönetici</option>
                                            <option value="Üye" style={{ background: '#0a0e1a' }}>👤 Üye</option>
                                        </select>
                                    </div>
                                );
                            })}
                        </div>
                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '12px', marginTop: '24px' }}>
                            <button onClick={() => setShowRoleManager(false)} style={{ background: 'rgba(255,255,255,0.05)', border: '1px solid rgba(255,255,255,0.1)', color: '#8B97B8', padding: '10px 20px', borderRadius: '8px', cursor: 'pointer', fontWeight: 600, fontSize: '13px' }}>Kapat</button>
                            <button onClick={() => { onSaveMembersClick(); setShowRoleManager(false); }} style={{ ...saveButtonStyle, marginTop: 0, padding: '10px 20px', borderRadius: '8px', display: 'flex', alignItems: 'center', gap: '6px' }}>💾 Kaydet</button>
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
};

export default MemberManagement;

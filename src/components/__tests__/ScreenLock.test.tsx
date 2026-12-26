import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import React from 'react';
import MemberManagement from '../Admin/MemberManagement';
import ScreenLockOverlay from '../Shared/ScreenLockOverlay';
import type { Member } from '../../context/ExchangeContext';

const sampleMembers: Member[] = [
    { id: 'admin-1', name: 'Admin', username: 'admin', password: '', role: 'Admin', status: 'Aktif' },
    { id: 'mgr-1', name: 'Hakan', username: 'hakan', password: '', role: 'Yönetici', status: 'Aktif' },
    { id: 'mgr-2', name: 'Kuyumcu 1', username: 'kuyumcu1', password: '', role: 'Yönetici', status: 'Aktif' },
    { id: 'mem-1', name: 'Kuyumcu 12', username: 'kuyumcu12', password: '', role: 'Üye', status: 'Aktif' },
];

function Harness({ role, currentUserId, onToggle }: {
    role: 'Admin' | 'Yönetici';
    currentUserId: string;
    onToggle: (id: string, locked: boolean) => Promise<{ ok: boolean; error?: string }>;
}) {
    const [list, setList] = React.useState<Member[]>(sampleMembers);
    return (
        <MemberManagement
            localMembers={list}
            setLocalMembers={setList}
            currentUserId={currentUserId}
            currentUserRole={role}
            onToggleScreenLock={onToggle}
            selectedMemberIds={new Set()}
            memberSearch=""
            setMemberSearch={() => {}}
            memberRoleFilter=""
            setMemberRoleFilter={() => {}}
            handleBulkDelete={() => {}}
            handleMemberChange={() => {}}
            handleDeleteMember={() => {}}
            handleSaveSettings={() => {}}
            toggleSelectMember={() => {}}
            handleSelectAll={() => {}}
            getRoleColor={() => ({ bg: '', text: '', border: '' })}
            getInitials={(n) => n.slice(0, 2).toUpperCase()}
            updateMemberPassword={async () => true}
        />
    );
}

describe('Uzaktan Ekran Karartma (YÖNETİCİNİZİ ARAYINIZ)', () => {
    beforeEach(() => {
        vi.spyOn(window, 'confirm').mockReturnValue(true);
    });

    it('Admin rolü Yönetici ve Üye ekranını karartabilir; Admin hesabını karartamaz', async () => {
        const onToggle = vi.fn().mockResolvedValue({ ok: true });
        render(<Harness role="Admin" currentUserId="admin-1" onToggle={onToggle} />);

        expect(screen.getByRole('button', { name: 'admin ekranını karart' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'hakan ekranını karart' })).toBeEnabled();
        const memBtn = screen.getByRole('button', { name: 'kuyumcu12 ekranını karart' });
        expect(memBtn).toBeEnabled();

        fireEvent.click(memBtn);
        await waitFor(() => {
            expect(onToggle).toHaveBeenCalledWith('mem-1', true);
        });
        expect(screen.getByRole('button', { name: 'kuyumcu12 ekran kilidini aç' })).toBeInTheDocument();
    });

    it('Yönetici rolü YALNIZCA Üye ekranını karartabilir; başka Yönetici ve Admin kilitlenemez', () => {
        const onToggle = vi.fn().mockResolvedValue({ ok: true });
        render(<Harness role="Yönetici" currentUserId="mgr-1" onToggle={onToggle} />);

        expect(screen.getByRole('button', { name: 'admin ekranını karart' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'hakan ekranını karart' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'kuyumcu1 ekranını karart' })).toBeDisabled();
        expect(screen.getByRole('button', { name: 'kuyumcu12 ekranını karart' })).toBeEnabled();
    });

    it('ScreenLockOverlay yalnızca YÖNETİCİNİZİ ARAYINIZ gösterir ve kapatma/çıkış butonu barındırmaz', () => {
        render(<ScreenLockOverlay />);
        expect(screen.getByRole('alertdialog')).toBeInTheDocument();
        expect(screen.getByText('YÖNETİCİNİZİ ARAYINIZ')).toBeInTheDocument();
        expect(screen.queryAllByRole('button')).toHaveLength(0);
    });
});

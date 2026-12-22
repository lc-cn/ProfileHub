'use client'

import { Pencil, Trash2, UserMinus } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useI18n } from '@/i18n/context'

/** 列表行的编辑与删除；名称写进无障碍标签，便于区分是哪一行 */
export function RowActions({ name, canEdit, canDelete, onEdit, onDelete, deleteLabel, detach = false }: {
  name: string
  canEdit: boolean
  canDelete: boolean
  onEdit: () => void
  onDelete: () => void
  deleteLabel: string
  /** 只是移出，不删除对象本身 */
  detach?: boolean
}) {
  const { t } = useI18n()
  const DeleteIcon = detach ? UserMinus : Trash2
  return (
    <>
      <Button variant="ghost" size="icon-sm" aria-label={`${t('experience.edit')} ${name}`} title={canEdit ? t('experience.edit') : t('experience.readOnly')} disabled={!canEdit} onClick={onEdit}>
        <Pencil className="size-4" aria-hidden />
      </Button>
      <Button variant="ghost" size="icon-sm" className="text-danger" aria-label={`${deleteLabel} ${name}`} title={canDelete ? deleteLabel : t('experience.readOnly')} disabled={!canDelete} onClick={onDelete}>
        <DeleteIcon className="size-4" aria-hidden />
      </Button>
    </>
  )
}

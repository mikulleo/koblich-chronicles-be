'use client'

import React, { useState } from 'react'
import { Button, useConfig, useDocumentInfo, useForm } from '@payloadcms/ui'

/**
 * "Preview PDF" on a weekly note in the admin: opens the PDF members can download,
 * built from what is in the editor right now — saved or not, draft or published.
 */
export const NotePdfPreview: React.FC = () => {
  const { id } = useDocumentInfo()
  const { getData } = useForm()
  const { config } = useConfig()
  const [working, setWorking] = useState(false)
  const [error, setError] = useState('')

  const preview = async () => {
    // Opened while the click still counts as the user's own — a tab opened after
    // the wait for the PDF would be stopped as a pop-up.
    const tab = window.open('', '_blank')
    if (tab) {
      tab.document.title = 'Preparing the PDF…'
      tab.document.body.innerHTML =
        '<p style="font: 16px system-ui, sans-serif; padding: 2rem; color: #566074;">Preparing the PDF…</p>'
    }

    setWorking(true)
    setError('')
    try {
      const note = getData()
      const response = await fetch(
        `${config.serverURL ?? ''}${config.routes.api}/membership/admin/notes/preview-pdf`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            id,
            title: note.title,
            teaser: note.teaser,
            content: note.content,
            publishedAt: note.publishedAt,
          }),
        },
      )
      if (!response.ok) {
        const body = await response.json().catch(() => null)
        throw new Error(body?.error || `The PDF could not be created (${response.status}).`)
      }

      const url = URL.createObjectURL(await response.blob())
      if (tab) {
        tab.location.href = url
      } else {
        // Pop-ups are blocked: hand the file over as a download instead
        const link = document.createElement('a')
        link.href = url
        link.download = 'weekly-note-preview.pdf'
        link.click()
      }
      setTimeout(() => URL.revokeObjectURL(url), 10 * 60 * 1000)
    } catch (caught) {
      tab?.close()
      setError(caught instanceof Error ? caught.message : 'The PDF could not be created.')
    } finally {
      setWorking(false)
    }
  }

  return (
    <div style={{ marginBottom: '1.5rem' }}>
      <Button buttonStyle="secondary" size="medium" disabled={working} onClick={preview} margin={false}>
        {working ? 'Preparing the PDF…' : 'Preview PDF'}
      </Button>
      <p style={{ margin: '0.5rem 0 0', fontSize: '12px', lineHeight: 1.5, opacity: 0.7 }}>
        The PDF members can download, as the note stands right now — unsaved changes included.
        Nothing is published or sent.
      </p>
      {error && (
        <p role="alert" style={{ margin: '0.5rem 0 0', fontSize: '12px', color: 'var(--theme-error-500)' }}>
          {error}
        </p>
      )}
    </div>
  )
}

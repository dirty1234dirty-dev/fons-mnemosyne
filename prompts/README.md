# Prompts

這些是給 agent／維護者參考的提示詞範本。實際執行時：

- Plugin 會自動注入 `system-contract.md` 的內容（加上 core memory 摘要）。這是強制性的 session protocol：時間戳由系統寫入、所有輸出與程式碼變更自動記錄、每個回合與 session 結束都會重建完整 `session.md`。
- Checkpoint 由 plugin 自動產生，也可以在重要邊界呼叫 `fons_mnemosyne_checkpoint`。
- Compaction 由 `experimental.session.compacting` hook 自動產生 context。
- 若 session 被中斷，下一個 session 啟動時會先從 ledger 重建完整 `session.md` 與 `recovery/<id>.md`。

範本刻意簡短，避免把整份 transcript 塞進 context。任何摘要都應保留來源 event/page ID，讓後續可以查證。

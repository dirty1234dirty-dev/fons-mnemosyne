# Prompts

這些是給 agent／維護者參考的提示詞範本。實際執行時：

- Plugin 透過 `experimental.chat.system.transform` 注入 `system-contract.md` 的內容（指令契約與 ledger 指標，不含 core memory 或 transcript dump）。
- Checkpoint 由 plugin 在回合邊界自動產生，也可以在決策、計畫變更、大量工具輸出或工作類型切換前主動呼叫 `fons_mnemosyne_checkpoint`。
- Compaction 由 `experimental.session.compacting` hook 注入以最後一則使用者訊息檢索、800 token 預算的相關 context；工作類型切換或目前片段達到主動預算（預設 8000 tokens／40 events，於使用者訊息邊界與 recorder idle 檢查）時，系統另會寫入可逆的 `work_type_switch`／`proactive_size` segment compaction。
- 若 session 被中斷，下一個 session 啟動時會先從 ledger 重建完整 `session.md` 與 `recovery/<id>.md`。

範本刻意簡短，避免把整份 transcript 塞進 context。任何摘要都應保留來源 event/page ID，讓後續可以查證。

# Demi — Trợ lý AI đa lĩnh vực

Demi là ứng dụng trợ lý AI chạy trực tiếp trong trình duyệt. Ứng dụng kết hợp kho kiến thức cục bộ trên IndexedDB, tìm kiếm lai (từ khóa kết hợp ngữ nghĩa), công cụ học kiến thức từ người dùng (`/learn`), quy trình xuất/nhập JSON có ký xác thực SHA-256 và mô hình ngôn ngữ tùy chọn chạy hoàn toàn trên thiết bị.

> **Nguyên tắc cốt lõi:** ưu tiên dữ liệu cục bộ, không gửi prompt hay dữ liệu cá nhân đến dịch vụ AI đám mây, bảo toàn dữ liệu người dùng bằng transaction nguyên tử và không nạp toàn bộ kho kiến thức lớn vào bộ nhớ giao diện.

## Mục lục

- [Tính năng nổi bật](#tính-năng-nổi-bật)
- [Công nghệ sử dụng](#công-nghệ-sử-dụng)
- [Cấu trúc dự án](#cấu-trúc-dự-án)
- [Kiến trúc và luồng hoạt động](#kiến-trúc-và-luồng-hoạt-động)
- [Kho kiến thức, Xuất/Nhập JSON và Sao lưu](#kho-kiến-thức-xuấtnhập-json-và-sao-lưu)
- [Yêu cầu và cài đặt](#yêu-cầu-và-cài-đặt)
- [Các lệnh phát triển và kiểm thử](#các-lệnh-phát-triển-và-kiểm-thử)
- [Sử dụng Demi](#sử-dụng-demi)
- [Mô hình AI và tìm kiếm ngữ nghĩa](#mô-hình-ai-và-tìm-kiếm-ngữ-nghĩa)
- [Giao diện và khả năng tiếp cận](#giao-diện-và-khả-năng-tiếp-cận)
- [Quyền riêng tư, an toàn và giới hạn](#quyền-riêng-tư-an-toàn-và-giới-hạn)
- [CI/CD, triển khai và quy tắc bảo trì](#cicd-triển-khai-và-quy-tắc-bảo-trì)

---

## Tính năng nổi bật

- **Tra cứu kiến thức lai (Hybrid Retrieval):** Chuẩn hóa Unicode NFC, hỗ trợ tìm kiếm không phân biệt dấu Latin, tách token Unicode, n-gram, đối chiếu alias, cache ứng viên theo `WeakMap`, Levenshtein an toàn vượt 65.535 ký tự (`Uint32Array`), lọc từ khóa quá chung chung tránh khớp giả `score: 1` và xếp hạng kết hợp giữa chỉ mục từ vựng (`offlineEmbedding`, hỗ trợ chọn top khóa theo min-heap) và vector ngữ nghĩa pretrained (có biến `generation` chống race condition khi gỡ mô hình).
- **Dạy kiến thức trực tiếp (`/learn`):** Hỗ trợ thêm nhanh kiến thức qua chat, tự động chuẩn hóa từ khóa (loại trùng không phân biệt hoa/thường, giới hạn 1–30 từ khóa hợp lệ tối đa 120 ký tự mỗi từ khóa), tách riêng `id` đề xuất trùng lặp kèm `targetId` và gộp từ khóa cũ khi tạo đề xuất rà soát, quản lý lịch sử phiên bản và rà soát đề xuất xung đột.
- **Xuất / Nhập `demi-knowledge.json` an toàn:**
  - Tự động phát hiện xung đột nội dung giữa kiến thức mới học và kho hiện có.
  - Hỗ trợ đầy đủ 4 hướng xử lý cho từng mục xung đột: **Thay thế bản ghi cũ** (giữ mã ID cũ, ghi đè nội dung mới và tùy chọn xóa hoàn toàn bản ghi cũ ở cả tệp JSON xuất ra lẫn kho cục bộ), **Giữ riêng thành bản ghi mới**, **Giữ bản ghi cũ**, hoặc **Bỏ qua**.
  - Hiển thị thông báo trạng thái động theo từng nhóm hành động người dùng đang chọn.
  - Tự động ký và kiểm tra tính toàn vẹn bằng **SHA-256** (`checksum`), kèm xác thực metadata xử lý xung đột (`demiResolution`) và ràng buộc trường dữ liệu khi nhập lại.
- **Sao lưu & Gói kiến thức mở rộng:** Hỗ trợ sao lưu/khôi phục toàn bộ dữ liệu dạng JSON hoặc NDJSON có staging, khóa chống bấm đúp, dọn trạng thái xác nhận ngay khi commit xong và rollback nguyên tử; hỗ trợ tạo và cài đặt gói kiến thức kèm kiểm tra manifest, checksum và giấy phép.
- **Mô hình ngôn ngữ trên thiết bị (On-device LLM):** Tích hợp tùy chọn `onnx-community/Qwen2.5-0.5B-Instruct` qua `@huggingface/transformers`, chạy độc lập trong Web Worker với WebGPU (`q4f16`) hoặc WASM (`q4`), hỗ trợ streaming an toàn cặp surrogate UTF-16, giới hạn tổng ngân sách ký tự ngữ cảnh `<reference_data>`, dừng sinh phản hồi và tự động giải phóng bộ nhớ sau 5 phút không hoạt động.
- **Giao diện thích ứng (Responsive):** Hỗ trợ đầy đủ từ màn hình điện thoại nhỏ (320 px) đến máy tính bảng và PC, mặc định chủ đề tối xanh navy với tùy chọn chuyển sang chế độ sáng.

---

## Công nghệ sử dụng

| Thành phần | Công nghệ / Phiên bản |
| --- | --- |
| Giao diện | React `^19.0.1`, Tailwind CSS `^4.3.3`, `lucide-react` |
| Đóng gói & Dev Server | Vite `^8.3.0`, `@vitejs/plugin-react` `^6.1.1` |
| AI & Embedding cục bộ | `@huggingface/transformers` `^4.3.2` (WebGPU / WASM + `coi-serviceworker.js`) |
| Lưu trữ cục bộ | IndexedDB (schema v15), Web Workers, `BroadcastChannel` |
| Kiểm thử | Node.js Test Runner (`node --experimental-strip-types --test`), Vitest `^4.0.0`, Testing Library, `fake-indexeddb`, Playwright Chromium |
| Kiểm tra tĩnh | ESLint `^10.16.0`, TypeScript (`typescript-7` `^7.0.2` `--noEmit`) |

---

## Cấu trúc dự án

```text
.
├── .github/workflows/
│   ├── browser-benchmark.yml   # Workflow benchmark Chromium (quy mô tới 1 triệu bản ghi)
│   └── main.yml                # Workflow kiểm tra PR, release và deploy GitHub Pages
├── scripts/
│   ├── benchmark-knowledge.mjs         # Đo hiệu năng IndexedDB, embedding và test trình duyệt thật
│   ├── build-knowledge-pack.mjs        # Đóng gói nguồn tri thức thành manifest + JSONL
│   ├── run-browser-benchmark-series.mjs# Chạy chuỗi đo warm-up + 3 lần tính median/p95
│   ├── test-llm-inference-browser.mjs  # Kiểm thử suy luận LLM trên Chromium thật
│   └── test-responsive-ui.mjs          # Kiểm thử responsive trên nhiều kích thước màn hình
├── src/
│   ├── app/
│   │   ├── App.jsx                     # Khung ứng dụng chính và điều phối giao diện
│   │   ├── bootstrap/useDemiBootstrap.js # Quy trình khởi tạo, migration và nạp dữ liệu
│   │   ├── index.css                   # Cấu hình Tailwind CSS và theme tokens
│   │   └── main.tsx                    # Điểm khởi chạy React
│   ├── data/
│   │   └── demi-knowledge.json         # Kho kiến thức mặc định đóng gói kèm ứng dụng
│   ├── engines/
│   │   ├── learning/learningEngine.js  # Phân tích, chuẩn hóa và xác thực lệnh /learn
│   │   ├── llm/modelCatalog.js         # Danh mục model, chuẩn hóa hội thoại xen kẽ và prompt an toàn
│   │   └── retrieval/
│   │       ├── chatbotEngine.js        # Bộ máy truy xuất và chấm điểm ứng viên câu trả lời
│   │       ├── offlineEmbedding.js     # Vector từ vựng/subword ngoại tuyến
│   │       ├── pretrainedEmbedding.js  # Tải lazy và trích xuất vector granite-embedding-97m
│   │       └── pretrainedEmbeddingMath.js # Chuẩn hóa L2, lượng tử hóa vector 384 chiều
│   ├── features/
│   │   ├── backup/backupService.js     # Điều phối sao lưu/khôi phục giao diện
│   │   ├── chat/                       # Giao diện chat và runtime xử lý hội thoại
│   │   ├── knowledge/knowledgePack.js  # Quản lý gói kiến thức và kiểm tra xuất/nhập JSON
│   │   ├── learning/learningFeature.jsx# Learning Manager, xử lý xung đột khi xuất và lịch sử học
│   │   └── models/useModelRuntime.js  # Quản lý vòng đời tải/suy luận/dừng/giải phóng LLM
│   ├── infrastructure/
│   │   ├── backup/knowledgeBackup.js   # Sao lưu dạng luồng (JSON/NDJSON), staging & restore nguyên tử
│   │   ├── database/
│   │   │   ├── knowledgeDatabase.js    # Lớp truy cập IndexedDB v15, tìm kiếm & transaction
│   │   │   ├── generationIndexing.js   # Lưu trữ theo thế hệ (v14/v15) và bảng chỉ mục đảo
│   │   │   ├── legacyKnowledgeWriteBarrier.js # Hàng rào ghi đa tab & revision nguồn
│   │   │   └── repositories.js         # Repository phân trang cho dữ liệu custom/learned
│   │   └── workers/                    # Web Workers cho tìm kiếm kiến thức và suy luận LLM
│   ├── utils/
│   │   ├── chatStorage.js              # Quản lý lưu trữ, chuẩn hóa, xuất/nhập và ký SHA-256
│   │   └── textNormalization.js        # Bộ hàm chuẩn hóa văn bản, từ khóa và so khớp câu hỏi tập trung
│   ├── core.test.ts                    # Bộ unit & integration tests cho toàn bộ logic lõi
│   └── ui.test.jsx                     # Bộ kiểm thử giao diện React (jsdom + Testing Library)
├── benchmark.html                      # Trang phục vụ benchmark IndexedDB trên trình duyệt
├── eslint.config.js
├── index.html
├── LICENSE                             # Apache License 2.0
├── package.json
├── README.md                           # Tài liệu Markdown duy nhất của dự án
├── tsconfig.json
└── vite.config.ts
```

---

## Kiến trúc và luồng hoạt động

### 1. Luồng trả lời hội thoại

1. Người dùng nhập câu hỏi hoặc lệnh từ khung chat.
2. Nếu là lệnh `/learn`, `learningEngine.js` phân tích cú pháp, chuẩn hóa từ khóa và lưu bản ghi vào kho học tập.
3. Với câu hỏi thông thường, Demi tìm kiếm trên kho kiến thức cục bộ trước (qua `knowledgeSearch.worker.js` và IndexedDB).
4. Khi tìm thấy kết quả đạt ngưỡng tin cậy, hệ thống trả về câu trả lời trực tiếp kèm nguồn tham chiếu.
5. Nếu câu hỏi mở hoặc kho cục bộ chưa đủ thông tin và người dùng đã nạp mô hình LLM, Demi xây dựng ngữ cảnh an toàn (tách biệt tài liệu tham khảo khỏi chỉ thị hệ thống) và gọi `llm.worker.js` để sinh phản hồi dạng streaming.
6. **Tách biệt thành phần:** Knowledge Engine và LLM Engine vận hành độc lập; gỡ bỏ mô hình hội thoại không làm ảnh hưởng đến kho kiến thức, chỉ mục tìm kiếm hay embedding.

### 2. Kiến trúc lưu trữ IndexedDB (Schema v15)

- **Kho dữ liệu chính (legacy v13 authoritative):** gồm `knowledge` (khóa `[source, id]`), `knowledgeVersions`, `knowledgeReviews`, `restoreStaging` và `metadata`. Mọi thao tác khôi phục và ghi chép hiện tại chạy trong transaction nguyên tử.
- **Kiến trúc lưu trữ theo thế hệ (Generation-based stores v14/v15):**
  - Bổ sung các object store tách biệt theo thế hệ gồm `knowledgeGenerations`, `knowledgeByGeneration`, `knowledgeVersionsByGeneration`, `knowledgeReviewsByGeneration` cùng các bảng chỉ mục đảo (`knowledgeTokenLookup`, `knowledgeAliasLookup`, `knowledgeVectorLookup`, `knowledgePretrainedVectorLookup`) nhằm khắc phục giới hạn của IndexedDB không hỗ trợ `multiEntry` trên compound key path.
  - Cơ chế hàng rào ghi liên tab (`legacyKnowledgeWriteBarrier.js`) kết hợp `BroadcastChannel('demi-generation')` giúp đồng bộ revision nguồn, dual-write và chuyển đổi con trỏ nguyên tử.
  - Tính năng cắt chuyển sang chế độ đọc theo thế hệ được đặt sau cờ `knowledge:generation-cutover` (mặc định giữ `mode: 'legacy'` cho đến khi hoàn tất benchmark 1 triệu bản ghi trên Chromium CI).

---

## Kho kiến thức, Xuất/Nhập JSON và Sao lưu

### 1. Chuẩn hóa từ khóa và nhận diện xung đột tập trung

- Toàn bộ quy trình tạo mới, chỉnh sửa, gộp, xuất và khôi phục bản ghi đều dùng chung bộ hàm chuẩn hóa tập trung trong `src/utils/textNormalization.js`:
  - `normalizeRecordKeywords`: loại bỏ từ khóa trùng lặp không phân biệt hoa/thường theo chuẩn NFC, ưu tiên giữ lại từ khóa mới học, tự động trích xuất hoặc tạo từ khóa dự phòng cho câu hỏi dài/chỉ gồm ký tự đặc biệt và cắt đúng giới hạn **1–30 từ khóa** (mỗi từ khóa ≤ 120 ký tự).
  - `areQuestionsEquivalent`: so sánh câu hỏi chuẩn hóa và xử lý an toàn trường hợp câu hỏi chỉ chứa ký tự đặc biệt (tránh gộp nhầm các chuỗi rỗng sau chuẩn hóa).

### 2. Quy trình Xuất & Nhập `demi-knowledge.json`

1. **Rà soát xung đột trước khi xuất:** Nếu phát hiện câu trả lời mới học trùng chủ đề/câu hỏi với bản ghi có sẵn, giao diện `ExportConflictReview` cho phép chọn cách xử lý cho từng mục:
   - **Thay thế bản ghi cũ bằng câu trả lời đã học:** Giữ nguyên mã ID của bản ghi cũ, ghi đè nội dung mới; khi bật tùy chọn xóa cũ, bản ghi cũ trong kho cục bộ (IndexedDB và `localStorage`) cũng được xóa đồng bộ cùng lúc với tệp JSON xuất ra.
   - **Giữ riêng thành bản ghi mới:** Lưu bản ghi mới độc lập bên cạnh bản ghi cũ.
   - **Giữ bản ghi cũ / Bỏ qua mục này:** Không ghi đè dữ liệu gốc.
   - Khung thông báo trên giao diện tự động cập nhật nội dung tóm tắt chính xác theo các hành động đã chọn.
2. **Ký toàn vẹn SHA-256:** Tệp JSON xuất ra được tính hash SHA-256 trên nội dung chuẩn hóa để phát hiện mọi thay đổi ngoài ý muốn khi nhập lại.
3. **Xác thực khi nhập lại:** Kiểm tra cấu trúc `qaData`, độ dài và tính hợp lệ của `keywords`, tính hợp lệ của `demiResolution` (bao gồm `recordId` không rỗng) và đối chiếu chữ ký SHA-256 trước khi ghi vào kho.

### 3. Sao lưu toàn bộ & Khôi phục

- Sao lưu đầy đủ bao gồm toàn bộ kho kiến thức (`bundled`, `custom`, `learned`, `pack`), lịch sử phiên bản, danh sách đề xuất rà soát và metadata cần thiết.
- Quá trình khôi phục kiểm tra toàn bộ bản ghi qua vùng staging trước khi commit trong một transaction IndexedDB duy nhất; nếu bước commit gặp lỗi và `localStorage` đã thay đổi, hệ thống tự động khôi phục lại snapshot trước đó.

---

## Yêu cầu và cài đặt

- **Node.js:** phiên bản **22.12 trở lên**.
- **npm:** đi kèm Node.js.
- **Chromium:** chỉ cần cài một lần nếu chạy kiểm thử trình duyệt thật qua Playwright.

Cài đặt phụ thuộc:

```bash
npm ci --legacy-peer-deps
```

Khởi động máy chủ phát triển (mặc định tại `http://localhost:3000`, tự động cấu hình header `COOP`/`COEP` và `coi-serviceworker.js` cho WebGPU/WASM):

```bash
npm run dev
```

Build bản production và xem thử:

```bash
npm run build
npm run preview
```

---

## Các lệnh phát triển và kiểm thử

### Kiểm tra nhanh toàn diện (khuyến nghị trước khi commit/PR)

```bash
npm run check
```

Lệnh trên chạy tuần tự: `npm test` → `npm run lint` → `npm run typecheck` → `npm run clean` → `npm run build`.

### Chạy từng bước độc lập

```bash
npm test            # Chạy 191 unit/integration tests (Node) + 73 UI tests (Vitest)
npm run lint        # Kiểm tra ESLint trên src và scripts
npm run typecheck   # Kiểm tra kiểu TypeScript (typescript-7 --noEmit)
npm run clean       # Xóa thư mục dist
npm run build       # Build bản production và kiểm tra tài nguyên build
```

### Kiểm thử trên trình duyệt Chromium thật (Playwright)

Cài đặt Chromium một lần:

```bash
npx playwright install chromium
```

Các kịch bản kiểm thử trình duyệt thật:

```bash
npm run test:ui:browser         # Kiểm tra responsive từ 320 px đến desktop
npm run test:indexeddb:browser  # Kiểm tra IndexedDB thật, migration, restore & rollback
npm run test:embedding:browser  # Kiểm tra embedding pretrained ở cả chế độ online/offline
npm run test:llm:browser        # Kiểm tra suy luận mô hình ngôn ngữ trên trình duyệt thật
npm run check:release           # Chạy npm run check + ui + indexeddb + embedding trên Chromium
```

### Benchmark & Đóng gói tri thức

```bash
npm run benchmark:knowledge         # Benchmark kho kiến thức trên Chromium thật
npm run benchmark:knowledge:series  # Chạy 1 lần warm-up + 3 lần đo (median/p95)
npm run knowledge:pack -- ./knowledge-source.json programming.vi vi programming ./public/knowledge-packs
```

---

## Sử dụng Demi

### Dạy kiến thức qua chat

Cú pháp:

```text
/learn [câu hỏi] | [câu trả lời]
```

Ví dụ:

```text
/learn JavaScript là gì? | JavaScript là ngôn ngữ lập trình dùng để xây dựng ứng dụng web tương tác.
```

> Lưu ý: Kiến thức dạy cho Demi được lưu cục bộ trong trình duyệt hiện tại. Hãy xuất tệp `demi-knowledge.json` hoặc sao lưu định kỳ trước khi xóa dữ liệu trình duyệt hoặc chuyển thiết bị.

### Quản lý học tập (Learning Manager)

Trong cửa sổ **Học tập**, người dùng có thể:
- Tìm kiếm, chỉnh sửa hoặc xóa các kiến thức đã dạy.
- Xem lịch sử phiên bản và rà soát các đề xuất thay đổi.
- Xuất tệp `demi-knowledge.json` (kèm giao diện xử lý xung đột trực quan), nhập tệp kiến thức JSON, hoặc sao lưu/khôi phục toàn bộ kho dữ liệu.
- Tải, kiểm tra trạng thái hoặc gỡ bỏ mô hình ngôn ngữ cục bộ.

---

## Mô hình AI và tìm kiếm ngữ nghĩa

Demi tách biệt hoàn toàn giữa hai mô hình:

1. **Mô hình hội thoại:** `onnx-community/Qwen2.5-0.5B-Instruct` (giấy phép Apache-2.0 cho mô hình gốc), chạy trong `llm.worker.js`, ưu tiên WebGPU (`q4f16`) và tự động lùi về WASM (`q4`). Mô hình chỉ tải khi người dùng yêu cầu và tự giải phóng khỏi bộ nhớ nếu rảnh 5 phút.
2. **Mô hình tìm kiếm ngữ nghĩa:** `onnx-community/granite-embedding-97m-multilingual-r2-ONNX` (`q8`, 384 chiều, WASM), trích xuất vector đa ngôn ngữ phục vụ tìm kiếm lai; khi chưa có cache hoặc thiết bị ngoại tuyến hoàn toàn, hệ thống vẫn hoạt động bình thường nhờ chỉ mục từ vựng và vector ngoại tuyến.

---

## Giao diện và khả năng tiếp cận

- **Thích ứng đa màn hình:**
  - **Điện thoại (≥ 320 px):** thanh chủ đề mở dạng ngăn trượt, hỗ trợ phím `Escape`, giữ focus trong hộp thoại và trả focus về nút mở khi đóng; không phát sinh cuộn ngang.
  - **Máy tính bảng & PC:** bố cục nhiều cột với vùng cuộn độc lập cho danh sách hội thoại, nội dung chat và Learning Manager.
- **Chủ đề & trợ năng:** Mặc định giao diện tối xanh navy, hỗ trợ chuyển đổi sáng/tối lưu qua khóa `demi_theme`, tôn trọng `prefers-reduced-motion` và giữ vòng focus bàn phím rõ nét.

---

## Quyền riêng tư, an toàn và giới hạn

- Dữ liệu hội thoại và kiến thức lưu cục bộ trên thiết bị người dùng; không gửi prompt lên máy chủ AI bên ngoài trong kiến trúc hiện tại.
- Nội dung truy xuất từ kho kiến thức được bọc tách biệt làm dữ liệu tham khảo (`<reference_data>`), không thực thi như chỉ thị hệ thống của mô hình.
- Tài nguyên ONNX/embedding có thể cần kết nối mạng ở lần tải đầu tiên và phụ thuộc dung lượng cache trình duyệt cấp phép.
- Mô hình kích thước nhỏ (0.5B) chạy cục bộ có giới hạn về tốc độ và độ sâu suy luận so với các hệ thống đám mây lớn; người dùng cần tự kiểm chứng các thông tin quan trọng.

---

## CI/CD, triển khai và quy tắc bảo trì

### GitHub Actions

- **`.github/workflows/main.yml`:**
  - Trên mọi Pull Request vào `main` và nhánh `release/**`: chạy đầy đủ lint, unit/UI tests, typecheck, build và kiểm thử Chromium thật (`test:ui:browser`, `test:indexeddb:browser`, `test:embedding:browser`).
  - Trên nhánh `main`: build và triển khai tự động lên **GitHub Pages**.
- **`.github/workflows/browser-benchmark.yml`:** workflow tách riêng cho benchmark 1 triệu bản ghi và kiểm thử stress backup/restore trên Chromium thật.

### Trạng thái xác minh hiện tại & Quy tắc bảo trì

- **Kết quả kiểm tra cục bộ mới nhất:** `npm test` (**191** Node tests + **73** Vitest UI tests đạt), `npm run lint` (0 lỗi, 0 cảnh báo), `npm run typecheck` (0 lỗi), `npm run build` (thành công).
- **Cờ storage mặc định:** `knowledge:generation-cutover` giữ `mode: 'legacy'` an toàn cho tới khi benchmark 1 triệu bản ghi trên Chromium CI được xác nhận.
- **Quy tắc tài liệu & đóng góp:**
  1. Giữ `README.md` là tài liệu Markdown duy nhất của dự án.
  2. Giữ ranh giới rõ ràng giữa `app`, `features`, `engines`, `infrastructure` và `utils`.
  3. Bổ sung regression test cho mỗi lỗi được sửa hoặc tính năng thay đổi logic lưu trữ/tìm kiếm.
  4. Chạy `npm run check` (và các bài test Chromium liên quan nếu thay đổi UI/IndexedDB/embedding) trước khi gửi PR.

---

Phát hành theo giấy phép **Apache License 2.0** (chi tiết xem tệp `LICENSE`).
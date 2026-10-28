# 毕业论文 544 条文献：PDF 对应关系与参考文献核验

日期：2026-10-28。范围：毕业论文（收藏夹 JZ4T7L7K，包含子收藏夹，去重 544 条）。最终使用插件 0.3.106；中途发现缺陷后暂停、修复并复验，有效结果复用，失败中间结果不计为通过。

| 主条目检查结果 | 数量 |
|---|---:|
| 主 PDF 对应关系通过 | 183 |
| 主 PDF 暂无法核实 | 5 |
| 主 PDF 题名不符，待用户确认 | 1 |
| 主 PDF 读取失败 | 2 |
| 没有本地 PDF | 330 |
| 非期刊条目，按插件规则跳过 | 23 |

521 条期刊论文中，191 篇有本地 PDF、共 211 个附件；17 篇多附件。非期刊 23 条不进入论文抓取/分析流程，330 篇缺 PDF 无法验证全文对应关系。附加 PDF 单独只读核验，不自动改变主附件选择。

| PDF 附件检查结果 | 数量 |
|---|---:|
| PDF 对应关系通过 | 203 |
| PDF 暂无法核实 | 5 |
| PDF 读取失败 | 2 |
| PDF 题名不符，待用户确认 | 1 |

| 参考文献结果 | 数量 |
|---|---:|
| 本次确认排序 | 46 |
| 没有 DOI 定位证据（*） | 15 |
| 已有排序，复核缓存 | 8 |
| PDF 编号或版式未确认（*） | 94 |
| 旧缓存缺少 DOI 定位证据（*） | 5 |
| 对应关系仍待核实（*） | 15 |

参考文献只处理主 PDF 身份核验通过的 183 篇。已有排序项只复核缓存，不重新抓取全部引文。先补 + 再排序 *；空编号保留 null，未定位的已有 DOI 单独保留。PDF 编号连续但没有任何已有 DOI 定位证据时仍保留 *，不能视为匹配完成。

## PDF 异常与待核实项目

| 序号 | 条目 | DOI | 结果 | PDF 题名 / 说明 |
|---:|---|---|---|---|
| 25 | Notizen: radiative decay of non radiative surface plasmons excited by light | 10.1515/zna-1968-1247 | 主 PDF 暂无法核实 | PDF 首页题名和 DOI 无法与当前条目核实，未写入排序 |
| 38 | Spatial resolution versus contrast trade-off enhancement in high-resolution surface plasmon resonance imaging (SPRI) by metal surface nanostructure design | 10.1364/OE.26.010616 | 主 PDF 读取失败 | PDF 页面尚未就绪 |
| 70 | Surface plasmon resonance imaging of excitable cells | 10.1088/1361-6463/aaf849 | 主 PDF 读取失败 | PDF 页面尚未就绪 |
| 81 | Critical angle reflection imaging for quantification of molecular interactions on glass surface | 10.1038/s41467-021-23730-8 | 主 PDF 暂无法核实 | PDF 首页题名和 DOI 无法与当前条目核实，未写入排序 |
| 83 | Raman Spectrum of Graphene and Graphene Layers | 10.1103/PhysRevLett.97.187401 | 主 PDF 暂无法核实 | PDF 首页题名和 DOI 无法与当前条目核实，未写入排序 |
| 87 | Surface–plasmon microscopy | 10.1038/332615a0 | 主 PDF 暂无法核实 | PDF 首页题名和 DOI 无法与当前条目核实，未写入排序 |
| 202 | 3-D quasi-recurrent neural network for hyperspectral image denoising | 10.1109/TNNLS.2020.2978756 | 主 PDF 题名不符，待用户确认 | Direction Density-Based Secure Routing Protocol for Healthcare Data in Incompletely Predictable Networks |
| 292 | Surface-plasmon microscopy | 10.1038/339186a0 | 主 PDF 暂无法核实 | PDF 首页题名和 DOI 无法与当前条目核实，未写入排序 |

“排版文件名”不作为真实论文题名，也不提供以该文件名创建新论文的拆分目标。题名不符未自动拆分，只有用户在正式全文列菜单确认才会移动 PDF。

## 保留 * / + 或未取得数据的参考文献

| 序号 | 题名 | 数量 | 定位 DOI / 空位 | 结果与说明 |
|---:|---|---:|---|---|
| 2 | Direct measurement of the composite Goos–Hänchen shift of an optical beam | 25 | 0 / 25 | 没有 DOI 定位证据（*）；已有 API DOI 均未定位到 PDF 编号，保留 * |
| 4 | Ein neuer und fundamentaler Versuch zur Totalreflexion | 5 | 0 / 5 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 5 | Berechnung der Seitenversetzung des totalreflektierten Strahles | 3 | 0 / 3 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 6 | Large positive and negative lateral optical beam displacements due to surface plasmon resonance | 19 | 0 / 19 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 7 | Angular Goos–Hänchen Shift Sensor Using a Gold Film Enhanced by Surface Plasmon Resonance | 41 | 0 / 41 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 9 | Goos–Hänchen and Imbert–Fedorov beam shifts: an overview | 173 | 0 / 173 | 旧缓存缺少 DOI 定位证据（*）；历史缓存没有任何 DOI 定位证据，恢复 *，未删除 DOI |
| 11 | Goos-Hänchen shifts from absorbing media | 12 | 0 / 12 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 12 | Large positive and negative lateral optical beam shift in prism-waveguide coupling system | 10 | 0 / 10 | 没有 DOI 定位证据（*）；已有 API DOI 均未定位到 PDF 编号，保留 * |
| 13 | High performance multi-spectral interrogation for surface plasmon resonance imaging sensors | 21 | 0 / 21 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 14 | Wavelength-scanning surface plasmon resonance microscopy: A novel tool for real time sensing of cell-substrate interactions | 41 | 0 / 41 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 15 | Wavelength-dependent Goos-Hänchen shifts observed in one-dimensional photonic crystal films with different structures | 35 | 0 / 35 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 16 | An angular spectrum representation approach to the Goos-Hänchen shift | 12 | 0 / 12 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 17 | Displacement of the intensity peak in narrow beams reflected at a dielectric interface | 14 | 0 / 14 | 没有 DOI 定位证据（*）；已有 API DOI 均未定位到 PDF 编号，保留 * |
| 19 | Weak measurement of the composite Goos–Hänchen shift in the critical region | 21 | 18 / 3 | 对应关系仍待核实（*）；参考文献排序：PDF 21 条，API 核实 18 个 DOI，留空 3 个编号；6 个 API DOI 未定位、2 处冲突，保留 * |
| 20 | Label-free biosensing with singular-phase-enhanced lateral position shift based on atomically thin plasmonic nanomaterials | 50 | 45 / 5 | 对应关系仍待核实（*）；参考文献排序：PDF 50 条，API 核实 45 个 DOI，留空 5 个编号；8 个 API DOI 未定位、1 处冲突，保留 * |
| 21 | Electrically controlled goos-hänchen shift of a light beam reflected from the metal-insulator-semiconductor structure | 37 | 0 / 37 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 30 | Layer-Dependent Dielectric Function of Wafer-Scale 2D MoS <sub>2</sub> | 64 | 0 / 64 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 31 | Development of a Two-Dimensional Evaluation Method for Thin Layers Using Surface Plasmon Resonance | 14 | 0 / 14 | 旧缓存缺少 DOI 定位证据（*）；历史缓存没有任何 DOI 定位证据，恢复 *，未删除 DOI |
| 32 | Surface plasmon resonance sensors: review | 122 | 0 / 122 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 33 | Angle-scanning SPR imaging for detection of biomolecular interactions on microarrays | 21 | 0 / 21 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 34 | Modern Trends in Hyperspectral Image Analysis: A Review | 129 | 97 / 32 | 对应关系仍待核实（*）；参考文献排序：PDF 129 条，API 核实 97 个 DOI，留空 32 个编号；9 个 API DOI 未定位、5 处冲突，保留 * |
| 35 | From Bulk to Monolayer MoS2: Evolution of Raman Scattering | 26 | 0 / 26 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 36 | Resolution in surface plasmon microscopy | 14 | 0 / 14 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 37 | Spatial resolution in prism-based surface plasmon resonance microscopy | 48 | 0 / 48 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 39 | Surface Plasmon Resonance Imaging Using a High Numerical Aperture Microscope Objective | 14 | 0 / 14 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 41 | Analysis of protein interactions on protein arrays by a novel spectral surface plasmon resonance imaging | 38 | 0 / 38 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 44 | Well-Ordered Large-Pore Mesoporous Anatase TiO2 with Remarkably High Thermal Stability and Improved Crystallinity: Preparation, Characterization, and Photocatalytic Performance | 50 | 0 / 50 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 45 | Visible-Light Photocatalysis in Titania-Based Mesoporous Thin Films | 42 | 0 / 42 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 46 | Novel low-κ polyimide/mesoporous silica composite films: Preparation, microstructure, and properties | 45 | 0 / 45 | 旧缓存缺少 DOI 定位证据（*）；历史缓存没有任何 DOI 定位证据，恢复 *，未删除 DOI |
| 47 | An Optical Waveguide Sensor based on Mesoporous Silica Films with a Comparison to Surface Plasmon Resonance Sensors | 47 | 0 / 47 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 48 | Design Parameters and Sensitivity Analysis of Polymer-Cladded Porous Silicon Waveguides for Small Molecule Detection | 20 | 0 / 20 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 49 | Mesoporous materials as gas sensors | 237 | 0 / 237 | 旧缓存缺少 DOI 定位证据（*）；历史缓存没有任何 DOI 定位证据，恢复 *，未删除 DOI |
| 51 | Porosimetry for Thin Films of Metal-Organic Frameworks: A Comparison of Positron Annihilation Lifetime Spectroscopy and Adsorption-Based Methods | 125 | 0 / 125 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 52 | Comparing methods for measuring thickness, refractive index, and porosity of mesoporous thin films | 59 | 0 / 59 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 54 | Materials chemistry for low-k materials | 79 | 4 / 75 | 对应关系仍待核实（*）；参考文献排序：PDF 79 条，API 核实 4 个 DOI，留空 75 个编号；67 个 API DOI 未定位、5 处冲突，保留 * |
| 55 | Fabrication of Ordered Mesoporous Thin Films for Optical Waveguiding and Interferometric Chemical Sensing | 12 | 0 / 12 | 没有 DOI 定位证据（*）；参考文献排序：PDF 12 条，API 核实 0 个 DOI，留空 12 个编号；已有 11 个 API DOI 均未定位，保留 * |
| 58 | Surface-enhanced Raman scattering (SERS) biosensing based on nanoporous dielectric waveguide resonance | 24 | 0 / 24 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 59 | Mesoporous thin films: properties and applications | 235 | 0 / 235 | 旧缓存缺少 DOI 定位证据（*）；历史缓存没有任何 DOI 定位证据，恢复 *，未删除 DOI |
| 60 | Facile Strategy for Modulating the Nanoporous Structure of Ultrathin π-Conjugated Polymer Films for High-Performance Gas Sensors | 51 | 0 / 51 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 61 | Disordered Polymer Antireflective Coating for Improved Perovskite Photovoltaics | 29 | 0 / 29 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 62 | A detailed ellipsometric porosimetry and positron annihilation spectroscopy study of porous organosilicate-glass films with various ratios of methyl terminal and ethylene bridging groups | 66 | 0 / 66 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 63 | Easy preparation of nanoporous Ge/Cu3Ge composite and its high performances towards lithium storage | 36 | 0 / 36 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 65 | Investigation of pore structure and fractal characteristics of organic-rich Yanchang formation shale in central China by nitrogen adsorption/desorption analysis | 41 | 0 / 41 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 66 | Hybrid low dielectric constant thin films for microelectronics | 62 | 0 / 62 | 没有 DOI 定位证据（*）；参考文献排序：PDF 62 条，API 核实 0 个 DOI，留空 62 个编号；已有 46 个 API DOI 均未定位，保留 * |
| 67 | Physical adsorption characterization of nanoporous materials: progress and challenges | 156 | 0 / 156 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 68 | Multiplex spectral surface plasmon resonance imaging (SPRI) sensor based on the polarization control scheme | 36 | 0 / 36 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 69 | Surface Plasmon Resonance Microscopy: From Single‐Molecule Sensing to Single‐Cell Imaging | 73 | 0 / 73 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 71 | Nanometer-Resolved Mapping of Cell–Substrate Distances of Contracting Cardiomyocytes Using Surface Plasmon Resonance Microscopy | 46 | 31 / 15 | 对应关系仍待核实（*）；参考文献排序：PDF 46 条，API 核实 31 个 DOI，留空 15 个编号；8 个 API DOI 未定位、1 处冲突，保留 * |
| 72 | Surface plasmon resonance sensing: from purified biomolecules to intact cells | 61 | 46 / 15 | 对应关系仍待核实（*）；参考文献排序：PDF 61 条，API 核实 46 个 DOI，留空 15 个编号；15 个 API DOI 未定位、1 处冲突，保留 * |
| 77 | Quantitative Angle-Resolved SPR Imaging of DNA−DNA and DNA−Drug Kinetics | 16 | 0 / 16 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 78 | An angle-scanning surface plasmon resonance imaging device for detection of mismatched bases in caspase-3 DNA | 27 | 0 / 27 | 没有 DOI 定位证据（*）；参考文献排序：PDF 27 条，API 核实 0 个 DOI，留空 27 个编号；已有 26 个 API DOI 均未定位，保留 * |
| 82 | Graphene Thickness Determination Using Reflection and Contrast Spectroscopy | 35 | 0 / 35 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 84 | Spatially Resolved Spectroscopic Characterization of Nanostructured Films by Hyperspectral Dark-Field Microscopy | 42 | 0 / 42 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 85 | Hybridized Guided-Mode Resonances via Colloidal Plasmonic Self-Assembled Grating | 37 | 0 / 37 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 98 | A comprehensive review on plasmonic-based biosensors used in viral diagnostics | 117 | 92 / 25 | 对应关系仍待核实（*）；参考文献排序：PDF 117 条，API 核实 92 个 DOI，留空 25 个编号；28 个 API DOI 未定位、2 处冲突，保留 * |
| 134 | Multimodal hyperspectral optical microscopy | 48 | 0 / 48 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 199 | Point Spread Function of Objective-Based Surface Plasmon Resonance Microscopy | 49 | 0 / 49 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 211 | Unsupervised hyperspectral denoising based on deep image prior and least favorable distribution | 66 | 48 / 18 | 对应关系仍待核实（*）；参考文献排序：PDF 66 条，API 核实 48 个 DOI，留空 18 个编号；14 个 API DOI 未定位、1 处冲突，保留 * |
| 214 | Total-variation-regularized low-rank matrix factorization for hyperspectral image restoration | 52 | 37 / 15 | 对应关系仍待核实（*）；参考文献排序：PDF 52 条，API 核实 37 个 DOI，留空 15 个编号；8 个 API DOI 未定位、1 处冲突，保留 * |
| 216 | Spatial-spectral weighted nuclear norm minimization for hyperspectral image denoising | 61 | 0 / 61 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 217 | Hyperspectral image denoising based on global and nonlocal low-rank factorizations | 41 | 0 / 41 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 221 | Role of beam propagation in Goos–Hänchen and Imbert–Fedorov shifts | 18 | 0 / 18 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 251 | Achieving High Spatial Resolution Surface Plasmon Resonance Microscopy with Image Reconstruction | 29 | 0 / 29 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 261 | Goos–Hänchen effect enabled optical differential operation and image edge detection | 47 | 0 / 47 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 278 | One-dimensional surface plasmon resonance imaging system using wavelength interrogation | 9 | 0 / 9 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 280 | Analysis of tissue-substrate adhesion by hyperspectral surface plasmon resonance microscopy | 22 | 0 / 22 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 294 | Extreme sensitivity label-free biosensing platform based on topologically disruptive phase nano-optics | 46 | 0 / 46 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 295 | Targeted Sub-Attomole Cancer Biomarker Detection Based on Phase Singularity 2D Nanomaterial-Enhanced Plasmonic Biosensor | 69 | 0 / 69 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 303 | The Goos-Hänchen effect for surface plasmon polaritons | 18 | 0 / 18 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 304 | Goos-Hänchen and Imbert-Fedorov effects in Weyl semimetals | 51 | 0 / 51 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 305 | Goos-Hänchen and Imbert-Fedorov shifts for leaky guided modes | 17 | 0 / 17 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 306 | Electrically Tunable Goos–Hänchen Shift of Light Beam Reflected From a Graphene-on-Dielectric Surface | 36 | 33 / 3 | 对应关系仍待核实（*）；参考文献排序：PDF 36 条，API 核实 33 个 DOI，留空 3 个编号；3 个 API DOI 未定位、1 处冲突，保留 * |
| 307 | Giant and controllable Goos-Hänchen shifts based on surface plasmon resonance with graphene-MoS <sub>2</sub> heterostructure | 49 | 0 / 49 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 308 | Giant Goos-Hänchen shifts in non-Hermitian dielectric multilayers incorporated with graphene | 44 | 0 / 44 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 309 | Giant Goos-Hänchen Effect and Fano Resonance at Photonic Crystal Surfaces | 35 | 0 / 35 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 310 | Giant Goos-Hänchen Shifts in Au-ITO-TMDCs-Graphene Heterostructure and Its Potential for High Performance Sensor | 54 | 0 / 54 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 311 | Tunable Goos-Hänchen Shift Surface Plasmon Resonance Sensor Based on Graphene-hBN Heterostructure | 30 | 25 / 5 | 对应关系仍待核实（*）；参考文献排序：PDF 30 条，API 核实 25 个 DOI，留空 5 个编号；7 个 API DOI 未定位、1 处冲突，保留 * |
| 312 | Large negative Goos–Hanchen shift at metal surfaces | 21 | 0 / 21 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 313 | Detection of subwavelength Goos–Hänchen shifts from near-field intensities: a numerical simulation | 15 | 0 / 15 | 没有 DOI 定位证据（*）；参考文献排序：PDF 15 条，API 核实 0 个 DOI，留空 15 个编号；已有 12 个 API DOI 均未定位，保留 * |
| 314 | Goos-Hänchen shift in negatively refractive media | 10 | 0 / 10 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 315 | Goos–Hänchen and Imbert–Fedorov shifts of polarized vortex beams | 20 | 0 / 20 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 316 | Goos- Hänchen effect in the gaps of photonic crystals | 13 | 0 / 13 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 317 | Angular shift of a Gaussian beam reflected near the Brewster angle | 5 | 0 / 5 | 没有 DOI 定位证据（*）；参考文献排序：PDF 5 条，API 核实 0 个 DOI，留空 5 个编号；已有 5 个 API DOI 均未定位，保留 * |
| 318 | Precise control of positive and negative Goos-Hänchen shifts in graphene | 40 | 0 / 40 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 323 | Controlling Enhancement of Transmitted Goos‐Hänchen Shifts: From Symmetric to Unidirectional | 60 | 0 / 60 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 324 | Electrically Tunable Singular Phase and Goos–Hänchen Shifts in Phase‐Change‐Material‐Based Thin‐Film Coatings as Optical Absorbers | 51 | 0 / 51 | 没有 DOI 定位证据（*）；参考文献排序：PDF 51 条，API 核实 0 个 DOI，留空 51 个编号；已有 50 个 API DOI 均未定位，保留 * |
| 330 | Large positive and negative Goos-Hänchen shifts near the surface plasmon resonance in subwavelength grating | 31 | 24 / 7 | 对应关系仍待核实（*）；参考文献排序：PDF 31 条，API 核实 24 个 DOI，留空 7 个编号；5 个 API DOI 未定位、1 处冲突，保留 * |
| 331 | Advanced manipulation of surface plasmon resonance and the Goos-Hänchen shift in a coupler-free system | 45 | 0 / 45 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 334 | Realization of large transmitted optical Goos–Hänchen shifts in photonic crystal slabs | 33 | 30 / 3 | 对应关系仍待核实（*）；参考文献排序：PDF 33 条，API 核实 30 个 DOI，留空 3 个编号；9 个 API DOI 未定位、1 处冲突，保留 * |
| 336 | Refractive-index sensing based on large negative Goos-Hänchen shifts of a wavy dielectric grating | 49 | 0 / 49 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 337 | Giant Goos-Hänchen displacement enhanced by dielectric film in frustrated total internal reflection configuration | 15 | 0 / 15 | 没有 DOI 定位证据（*）；参考文献排序：PDF 15 条，API 核实 0 个 DOI，留空 15 个编号；已有 22 个 API DOI 均未定位，保留 * |
| 338 | Topologically enabled giant angle-insensitive goos-hänchen shift by tunable merging bound states in the continuum of a quasiflat band | 72 | 0 / 72 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 343 | Enhanced and controllable goos–hänchen shift with graphene surface plasmon in the terahertz regime | 37 | 0 / 37 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 345 | High-sensitivity goos-hanchen shift sensing based on bloch surface wave | 52 | 0 / 52 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 346 | Enhancing goos-hänchen shift based on magnetic dipole quasi-bound states in the continuum in all-dielectric metasurfaces | 72 | 0 / 72 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 347 | Goos-hänchen shifts of partially coherent light fields | 35 | 0 / 35 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 349 | Giant negative goos-hänchen shifts for a photonic crystal with a negative effective index | 19 | 0 / 19 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 350 | Giant goos-hänchen shift with a high reflectance assisted by interface states in photonic heterostructures | 50 | 0 / 50 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 352 | Giant goos-hänchen shifts with high reflection driven by fabry-perot quasibound states in the continuum in double-layer gratings | 98 | 0 / 98 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 356 | Giant mid-infrared goos–hänchen shifts via resonant optical tunneling in graphene/weyl-semimetal stacks | 65 | 0 / 65 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 357 | Enhanced control of the goos–hänchen shift at graphene-hyperbolic boron nitride multilayer hyper crystal | 51 | 0 / 51 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 358 | Reflection coefficients and goos-hanchen shifts in anisotropic and bianisotropic left-handed metamaterials | 30 | 0 / 30 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 359 | Goos–hänchen and imbert–fedorov shifts for paraxial X-waves | 42 | 0 / 42 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 360 | Goos-hnchen shift based on nearzero-refractive-index materials | 24 | 0 / 24 | 没有 DOI 定位证据（*）；参考文献排序：PDF 24 条，API 核实 0 个 DOI，留空 24 个编号；已有 22 个 API DOI 均未定位，保留 * |
| 361 | Goos-hänchen shift enhancement and refractive index sensing performance of black phosphorene-silicon multilayer films | 39 | 0 / 39 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 362 | Nonreciprocal goos-hänchen and photonic spin hall shifts driven by incident angle and polarization at a planar interface | 60 | 0 / 60 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 372 | Goos–hänchen effect singularities in transdimensional plasmonic films | 48 | 0 / 48 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 446 | Observation of giant Goos-Hänchen and angular shifts at designed metasurfaces | 37 | 33 / 4 | 对应关系仍待核实（*）；参考文献排序：PDF 37 条，API 核实 33 个 DOI，留空 4 个编号；3 个 API DOI 未定位、1 处冲突，保留 * |
| 447 | Construction of high-resolution goos–hänchen shift measurement system | 21 | 11 / 10 | 对应关系仍待核实（*）；参考文献排序：PDF 21 条，API 核实 11 个 DOI，留空 10 个编号；11 个 API DOI 未定位、1 处冲突，保留 * |
| 450 | Observation of the Goos-Hänchen shift in graphene via weak measurements | 49 | 0 / 49 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 451 | Measurement of positive and negative Goos–Hänchen effects for metallic gratings near Wood anomalies | 21 | 0 / 21 | 没有 DOI 定位证据（*）；参考文献排序：PDF 21 条，API 核实 0 个 DOI，留空 21 个编号；已有 20 个 API DOI 均未定位，保留 * |
| 452 | Realization of a measurement of a ‘‘weak value’’ | 8 | 0 / 8 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 455 | Simple technique for measuring the Goos–Hänchen effect with polarization modulation and a position-sensitive detector | 8 | 0 / 8 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 457 | How the result of a measurement of a component of the spin of a spin- <i>1/2</i> particle can turn out to be 100 | 1 | 0 / 1 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 458 | Observation of the Goos-Hänchen Effect in a Phase-Conjugate Mirror | 23 | 0 / 23 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 459 | Measurement of the Nonlinear Goos-Hänchen Effect for Gaussian Optical Beams | 16 | 0 / 16 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 461 | Direct measurement of the optical Goos-Hänchen effect in lasers | 18 | 0 / 18 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 465 | Roadmap on Weak Measurements in Optics | 103 | 0 / 103 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 467 | Precision metrology using weak measurements | 43 | 0 / 43 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 468 | Axial dependence of optical weak measurements in the critical region | 39 | 0 / 39 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 486 | Unified theory for Goos-Hänchen and Imbert-Fedorov effects | 2 | 0 / 2 | 没有 DOI 定位证据（*）；参考文献排序：PDF 2 条，API 核实 0 个 DOI，留空 2 个编号；已有 23 个 API DOI 均未定位，保留 * |
| 487 | Total Reflection: A New Evaluation of the Goos–Hänchen Shift | 11 | 0 / 11 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 489 | Enhanced Goos-Hänchen Shift of SPR Sensor with TMDCs and Doped PANI/Chitosan Composites for Heavy Metal Ions Detection in Aquatic Environment | 68 | 0 / 68 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 490 | Large and negative Goos–Hänchen shift near the Brewster dip on reflection from weakly absorbing media | 27 | 0 / 27 | 没有 DOI 定位证据（*）；参考文献排序：PDF 27 条，API 核实 0 个 DOI，留空 27 个编号；已有 19 个 API DOI 均未定位，保留 * |
| 491 | Goos-Hänchen shifts in frustrated total internal reflection studied with wave-packet propagation | 33 | 0 / 33 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 492 | Reflection and Transmission of Beams at a Dielectric Interface | 12 | 0 / 12 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 494 | Closed-form expression for the Goos-Hänchen lateral displacement | 27 | 0 / 27 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |
| 498 | Lateral displacement of a light beam at a dielectric interface* | 2 | 0 / 2 | 没有 DOI 定位证据（*）；参考文献排序：PDF 2 条，API 核实 0 个 DOI，留空 2 个编号；已有 5 个 API DOI 均未定位，保留 * |
| 499 | Lateral shifts and angular deviations of gaussian optical beams reflected by and transmitted through dielectric blocks: a tutorial review | 59 | 0 / 59 | PDF 编号或版式未确认（*）；参考文献排序：参考文献编号不连续或版式未能确认，保留 * |

## 安全与证据

- 记录中的条目题名、DOI、摘要、Extra、普通标签和期刊字段比较：保持不变。PDF 归属：保持不变。
- 无 AI 调用；没有自动拆分、删除或替换附件。参考文献仅更新本次授权的缓存，已有 DOI 做保留检查。
- 本地 JSON 证据位于 `work/batch544/`，含逐条结果、最终汇总及匹配前的 DOI 图备份；没有保存 PDF 正文或 API Key。
- 中途修复：首页身份缓存覆盖完整解析、排版文件名误判、无 DOI 定位证据误消除 *。另增加页面就绪等待；未因此全部消除的读取失败如实保留。
- 临时测试窗口“缺少服务参数”是直接创建测试窗口造成的启动提示覆盖问题，已等待启动完成后再接管；正式右键窗口服务参数已核验。
- 正式全文显示 `x 页* → x 页`，已在同一篇上实测；文件/身份变化会恢复 *。

最终本地复核：183 篇既有 DOI 全部保留；5 条历史空编号缓存已恢复 *；183 篇通过项的全文确认状态均有效。

测试中 Crossref 出现 1 次 429，但不同模块的暂停状态未统一，仍有后续请求；测试结束后已在共享 HTTP 层修复，17 项相关测试通过，未为复验而故意发起限流请求。

最终正常重启：0.3.106 health.ok=true；已安装包与发布包哈希一致；本次临时 user.js 已移除、调试首选项恢复，64051 无监听。

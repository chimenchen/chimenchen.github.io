// xilianChart namespace
var xilianChart = xilianChart || {};

// 保存图表实例
xilianChart.chartInstance = null;

// echarts 約 1MB，首屏不阻塞加載：第一次繪圖時才動態插入 <script>
var echartsLoadingPromise = null;


// 力導向佈局算穩之後把位置「凍結」：改成 layout:'none'，把算好的 x/y 寫回節點。
// 否則拖動節點時 ECharts 會重跑力導向，看起來像整張圖在旋轉、被拖的節點反而沒動。
function freezeForceLayout(chart) {
    var prev = null;
    var tries = 0;
    var timer = setInterval(function() {
        tries++;
        var pts = null;
        try {
            var seriesModel = chart.getModel().getSeriesByIndex(0);
            if (!seriesModel || seriesModel.subType !== 'graph') { clearInterval(timer); return; }
            var data = seriesModel.getData();
            pts = [];
            for (var i = 0; i < data.count(); i++) {
                var L = data.getItemLayout(i);
                pts.push((L && isFinite(L[0]) && isFinite(L[1])) ? [L[0], L[1]] : null);
            }
        } catch (e) {
            clearInterval(timer);
            return;
        }
        var maxDelta = Infinity;
        if (prev && prev.length === pts.length) {
            maxDelta = 0;
            for (var i = 0; i < pts.length; i++) {
                if (!pts[i] || !prev[i]) { continue; }
                var dx = pts[i][0] - prev[i][0];
                var dy = pts[i][1] - prev[i][1];
                var d = Math.sqrt(dx * dx + dy * dy);
                if (d > maxDelta) { maxDelta = d; }
            }
        }
        prev = pts;
        if (maxDelta < 1.0 || tries > 25) {
            clearInterval(timer);
            applyFrozenLayout(chart, pts);
        }
    }, 200);
}

function applyFrozenLayout(chart, pts) {
    try {
        var opt = chart.getOption();
        var series = opt && opt.series && opt.series[0];
        if (!series || series.layout !== 'force') { return; }
        var nodes = series.data || [];
        for (var i = 0; i < nodes.length && i < pts.length; i++) {
            if (!pts[i]) { continue; }
            nodes[i] = Object.assign({}, nodes[i], { x: pts[i][0], y: pts[i][1] });
        }
        series.data = nodes;
        series.layout = 'none';
        delete series.force;
        chart.setOption(opt);
    } catch (e) {
        console.warn('凍結佈局失敗', e);
    }
}

function ensureEchartsLoaded() {
    if (window.echarts) {
        return Promise.resolve(window.echarts);
    }
    if (!echartsLoadingPromise) {
        echartsLoadingPromise = new Promise(function(resolve, reject) {
            var script = document.createElement('script');
            script.src = '/js/echarts.min.js';
            script.async = true;
            script.onload = function() { resolve(window.echarts); };
            script.onerror = function() {
                echartsLoadingPromise = null; // 允許重試
                reject(new Error('echarts 加載失敗'));
            };
            document.head.appendChild(script);
        });
    }
    return echartsLoadingPromise;
}

// 应用图表样式
xilianChart.applyChartStyles = function(cssContent) {
    const styleElement = document.createElement('style');
    styleElement.textContent = cssContent;
    document.head.appendChild(styleElement);
};

// 解析 CSS 变量
xilianChart.parseCSSVariables = function(option) {
    function parseValue(value) {
        if (typeof value === 'string' && value.startsWith('var(')) {
            return getComputedStyle(document.documentElement).getPropertyValue(value.slice(4, -1)).trim();
        }
        return value;
    }
    function parseObject(obj) {
        for (let key in obj) {
            if (typeof obj[key] === 'object') {
                parseObject(obj[key]);
            } else {
                obj[key] = parseValue(obj[key]);
            }
        }
    }
    parseObject(option);
    return option;
};

// 计算初始缩放级别
xilianChart.calculateInitialZoom = function(chartDom, nodeCount) {
    const width = chartDom.clientWidth;
    const height = chartDom.clientHeight - 60;
    const area = Math.pow(Math.min(width, height), 2);
    const baseArea = 1000000;
    const baseNodeCount = 100;
    const minZoom = 0.1;
    const maxZoom = 2;
    const areaFactor = Math.sqrt(area / baseArea);
    const nodeFactor = Math.sqrt(baseNodeCount / nodeCount);
    const zoom = areaFactor * nodeFactor * 0.6;
    return Math.max(minZoom, Math.min(maxZoom, zoom));
};

// 保存原始大小信息
xilianChart.saveOriginalSizes = function(option) {
    if (option.series && option.series[0]) {
        option.series[0].originalSymbolSizes = [];
        option.series[0].originalLabelFontSizes = [];
        
        if (option.series[0].data) {
            option.series[0].data.forEach(node => {
                option.series[0].originalSymbolSizes.push(node.symbolSize || 20);
                option.series[0].originalLabelFontSizes.push(node.label ? node.label.fontSize || 12 : 12);
            });
        }
    }
};

// 应用缩放到选项
xilianChart.applyZoomToOption = function(option, zoom) {
    if (option.series && option.series[0]) {
        const series = option.series[0];
        
        // 更新节点大小
        if (series.data && series.originalSymbolSizes) {
            series.data.forEach((node, index) => {
                const originalSize = series.originalSymbolSizes[index];
                if (originalSize) {
                    node.symbolSize = originalSize * zoom;
                }
            });
        }
        
        // 更新标签字体大小
        if (series.data && series.originalLabelFontSizes) {
            series.data.forEach((node, index) => {
                const originalFontSize = series.originalLabelFontSizes[index];
                if (originalFontSize && node.label) {
                    node.label.fontSize = originalFontSize * zoom;
                }
            });
        }
    }
};

// 工具提示格式化函数
xilianChart.tooltipFormatter = function(params) {
    if (params.data && params.data.desc) {
        return '<div class="echarts-tooltip-content">' + params.data.desc + '</div>';
    }
    return params.name;
};

// 類別節點／連線選取：高亮目前選取的連線
xilianChart.applyCategoryLinkHighlight = function(chartDom) {
    var chart = chartDom.chartInstance;
    var originalLinks = chartDom._xilianOriginalLinks;
    if (!chart || !originalLinks || !originalLinks.length) { return; }
    var selection = chartDom._xilianCategorySelection || null;
    var selectedId = selection && selection.kind === 'edge' ? selection.linkId : null;
    var strongColor = getComputedStyle(document.documentElement)
        .getPropertyValue('--color-link-category-strong').trim() || '#aa4';
    var links = originalLinks.map(function(item) {
        var link = JSON.parse(JSON.stringify(item));
        if (selectedId && link.linkId === selectedId) {
            link.lineStyle = link.lineStyle || {};
            link.lineStyle.width = Math.max(link.lineStyle.width || 1, 4);
            link.lineStyle.opacity = 1;
            link.lineStyle.type = 'solid';
            link.lineStyle.color = strongColor;
        }
        return link;
    });
    chart.setOption({ series: [{ links: links }] });
};

// 發送目前篩選條件到 Yew 的隱藏 input
xilianChart.publishCategoryFilter = function(payload) {
    var input = document.getElementById('xilian-category-filter');
    if (!input) { return; }
    input.value = payload ? JSON.stringify(payload) : '';
    input.dispatchEvent(new Event('input', { bubbles: true }));
};

// 清除目前選取的類別節點／連線
xilianChart.clearCategoryLinkSelection = function(chartDom) {
    if (!chartDom || !chartDom._xilianCategorySelection) { return; }
    chartDom._xilianCategorySelection = null;
    xilianChart.applyCategoryLinkHighlight(chartDom);
    xilianChart.publishCategoryFilter(null);
};

// 供 Yew 的膠囊關閉按鈕呼叫
xilianChart.clearCategoryLinkSelectionFromPage = function() {
    var chartDom = document.querySelector('.xilian-chart');
    if (chartDom) {
        xilianChart.clearCategoryLinkSelection(chartDom);
    }
};

// 綁定類別節點與連線點擊：單選、再點同一項取消、點空白取消
xilianChart.bindCategoryLinkClicks = function(chart, chartDom) {
    if (!chart) { return; }
    if (chartDom._xilianEdgeClickHandler) {
        chart.off('click', chartDom._xilianEdgeClickHandler);
    }
    chartDom._xilianEdgeClickHandler = function(params) {
        var data = params && params.data;
        if (!data || !document.getElementById('xilian-category-filter')) { return; }
        var selection = chartDom._xilianCategorySelection || null;
        var key = null, payload = null, linkId = null;
        if (params.dataType === 'edge' && (data.linkKind === 'category' || data.linkKind === 'combined_category')) {
            key = 'edge|' + data.linkId;
            linkId = data.linkId;
            payload = {
                kind: data.linkKind,
                category_type: data.categoryType || '',
                a: data.sourceValue,
                b: data.targetValue
            };
        } else if (params.dataType === 'node' && (data.nodeKind === 'category' || data.nodeKind === 'combined_category')) {
            key = 'node|' + data.nodeKind + '|' + (data.categoryType || '') + '|' + data.categoryValue;
            payload = {
                kind: data.nodeKind === 'combined_category' ? 'combined_category_node' : 'category_node',
                category_type: data.categoryType || '',
                a: data.categoryValue,
                b: ''
            };
        } else {
            return;
        }
        if (selection && selection.key === key) {
            xilianChart.clearCategoryLinkSelection(chartDom);
            return;
        }
        chartDom._xilianCategorySelection = { key: key, kind: params.dataType === 'edge' ? 'edge' : 'node', linkId: linkId };
        xilianChart.applyCategoryLinkHighlight(chartDom);
        xilianChart.publishCategoryFilter(payload);
    };
    chart.on('click', chartDom._xilianEdgeClickHandler);

    if (chartDom._xilianZrClickHandler) {
        chart.getZr().off('click', chartDom._xilianZrClickHandler);
    }
    chartDom._xilianZrClickHandler = function(event) {
        if (!event.target && document.getElementById('xilian-category-filter')) {
            xilianChart.clearCategoryLinkSelection(chartDom);
        }
    };
    chart.getZr().on('click', chartDom._xilianZrClickHandler);
};

// 预处理图表选项
xilianChart.preprocessOption = function(option) {
    // 解析 CSS 变量
    option = xilianChart.parseCSSVariables(option);
    
    if (option.tooltip && option.tooltip.formatter === "tooltipFormatter") {
        option.tooltip.formatter = xilianChart.tooltipFormatter;
    }
    
    // 设置 toolbox 功能
    xilianChart.setupToolboxFeatures(option);
    
    return option;
};

// 设置 toolbox 功能
xilianChart.setupToolboxFeatures = function(option) {
    if (option.toolbox && option.toolbox.feature) {
        // 增加斥力
        if (option.toolbox.feature.myRepulsionIncrease) {
            option.toolbox.feature.myRepulsionIncrease.onclick = function() {
                console.log('增加斥力');
                const chart = xilianChart.chartInstance;
                if (chart) {
                    const currentOption = chart.getOption();
                    if (currentOption.series && currentOption.series[0] && currentOption.series[0].force) {
                        const newRepulsion = (currentOption.series[0].force.repulsion || 100) * 1.2;
                        console.log('新斥力值:', newRepulsion);
                        // 使用 setOption 方法更新
                        chart.setOption({
                            series: [{
                                force: {
                                    repulsion: newRepulsion
                                }
                            }]
                        });
                    }
                }
            };
        }
        
        // 减少斥力
        if (option.toolbox.feature.myRepulsionDecrease) {
            option.toolbox.feature.myRepulsionDecrease.onclick = function() {
                console.log('减少斥力');
                const chart = xilianChart.chartInstance;
                if (chart) {
                    const currentOption = chart.getOption();
                    if (currentOption.series && currentOption.series[0] && currentOption.series[0].force) {
                        const newRepulsion = Math.max(10, (currentOption.series[0].force.repulsion || 100) * 0.8);
                        console.log('新斥力值:', newRepulsion);
                        chart.setOption({
                            series: [{
                                force: {
                                    repulsion: newRepulsion
                                }
                            }]
                        });
                    }
                }
            };
        }
        
        // 减少重力
        if (option.toolbox.feature.myGravityDecrease) {
            option.toolbox.feature.myGravityDecrease.onclick = function() {
                console.log('减少重力');
                const chart = xilianChart.chartInstance;
                if (chart) {
                    const currentOption = chart.getOption();
                    if (currentOption.series && currentOption.series[0] && currentOption.series[0].force) {
                        const newGravity = Math.max(0.01, (currentOption.series[0].force.gravity || 0.1) * 0.8);
                        console.log('新重力值:', newGravity);
                        chart.setOption({
                            series: [{
                                force: {
                                    gravity: newGravity
                                }
                            }]
                        });
                    }
                }
            };
        }
        
        // 增加重力
        if (option.toolbox.feature.myGravityIncrease) {
            option.toolbox.feature.myGravityIncrease.onclick = function() {
                console.log('增加重力');
                const chart = xilianChart.chartInstance;
                if (chart) {
                    const currentOption = chart.getOption();
                    if (currentOption.series && currentOption.series[0] && currentOption.series[0].force) {
                        const newGravity = Math.min(2, (currentOption.series[0].force.gravity || 0.1) * 1.2);
                        console.log('新重力值:', newGravity);
                        chart.setOption({
                            series: [{
                                force: {
                                    gravity: newGravity
                                }
                            }]
                        });
                    }
                }
            };
        }
        
        // 放大
        if (option.toolbox.feature.myZoomIn) {
            option.toolbox.feature.myZoomIn.onclick = function() {
                console.log('放大');
                const chart = xilianChart.chartInstance;
                if (chart) {
                    const currentOption = chart.getOption();
                    if (currentOption.series && currentOption.series[0]) {
                        const newZoom = (currentOption.series[0].zoom || 1) * 1.2;
                        console.log('新缩放值:', newZoom);
                        chart.setOption({
                            series: [{
                                zoom: newZoom
                            }]
                        });
                    }
                }
            };
        }
        
        // 缩小
        if (option.toolbox.feature.myZoomOut) {
            option.toolbox.feature.myZoomOut.onclick = function() {
                console.log('缩小');
                const chart = xilianChart.chartInstance;
                if (chart) {
                    const currentOption = chart.getOption();
                    if (currentOption.series && currentOption.series[0]) {
                        const newZoom = Math.max(0.1, (currentOption.series[0].zoom || 1) * 0.8);
                        console.log('新缩放值:', newZoom);
                        chart.setOption({
                            series: [{
                                zoom: newZoom
                            }]
                        });
                    }
                }
            };
        }
    }
};

// 创建或更新图表
xilianChart.createOrUpdateChart = async function(chartDom, optionsStr, createNewInstance) {
    // 等 echarts 就緒（首次調用會下載）
    await ensureEchartsLoaded();
    console.log('xilianChart.createOrUpdateChart called');
    console.log('Chart DOM:', chartDom);
    console.log('Chart DOM size:', {
        width: chartDom.clientWidth,
        height: chartDom.clientHeight
    });
    
    var options = JSON.parse(optionsStr);
    console.log('Parsed options:', options);
    
    // 应用样式
    if (options.css) {
        xilianChart.applyChartStyles(options.css);
    }
    
    // 提取option部分
    var chartOption = options.option || options;
    console.log('Chart option before preprocess:', chartOption);
    
    // 确保启用 roam 功能
    if (chartOption.series && chartOption.series[0]) {
        if (chartOption.series[0].roam === undefined) {
            chartOption.series[0].roam = true;
            console.log('Enabled roam for series');
        }
    }
    
    // 计算初始缩放级别
    let initialZoom = 1.0;
    if (chartOption.series && chartOption.series[0] && chartOption.series[0].data) {
        const nodeCount = chartOption.series[0].data.length;
        initialZoom = xilianChart.calculateInitialZoom(chartDom, nodeCount);
        console.log("initialZoom", initialZoom);
        
        // 直接设置 zoom 属性
        chartOption.series[0].zoom = initialZoom;
        console.log('Set zoom property:', initialZoom);
    }
    
    // 预处理图表选项
    chartOption = xilianChart.preprocessOption(chartOption);
    console.log('Chart option after preprocess:', chartOption);
    
    // 保存原始連線資料，供類別連線選取高亮／還原使用
    if (chartOption.series && chartOption.series[0]) {
        chartDom._xilianOriginalLinks = JSON.parse(JSON.stringify(chartOption.series[0].links || []));
    } else {
        chartDom._xilianOriginalLinks = [];
    }
    chartDom._xilianCategorySelection = null;
    
    // 如果是创建新实例，先销毁旧实例
    if (createNewInstance || !chartDom.chartInstance) {
        console.log('Creating new chart instance');
        if (chartDom.chartInstance) {
            console.log('Disposing old chart instance');
            chartDom.chartInstance.dispose();
        }
        chartDom.chartInstance = echarts.init(chartDom);
        console.log('Chart instance created:', chartDom.chartInstance);
        
        // 保存到全局命名空间
        xilianChart.chartInstance = chartDom.chartInstance;
    }
    
    try {
        // 设置配置项并渲染图表
        console.log('Setting chart option...');
        chartDom.chartInstance.setOption(chartOption);
        console.log('Chart option set successfully');

        xilianChart.bindCategoryLinkClicks(chartDom.chartInstance, chartDom);

        // 力導向佈局：只有「不跑動畫」的模式（反切系聯，節點多）才在算穩後凍結位置；
        // 其他模式保留會動畫的力導向，拖動節點時可以即時重新佈局。
        var graphSeries = chartOption && chartOption.series && chartOption.series[0];
        if (graphSeries && graphSeries.layout === 'force'
            && graphSeries.force && graphSeries.force.layoutAnimation === false) {
            freezeForceLayout(chartDom.chartInstance);
        }
        
        // 检查图表实例状态
        console.log('Chart instance exists:', !!chartDom.chartInstance);
        console.log('Chart instance is disposed:', chartDom.chartInstance.isDisposed());
    } catch (error) {
        console.error('Error setting chart option:', error);
    }
    
    // 响应式调整
    window.addEventListener('resize', function() {
        if (chartDom.chartInstance) {
            chartDom.chartInstance.resize();
        }
    });
};
